import { Cropper, getViewportCenter } from '../Cropper.js'
import { actionLabel, readOptions } from '../options.js'
import { Toolbar } from './Toolbar.js'
import { clamp, isHTMLElement, resolveOwnerDocument } from '../utils.js'

/** @type {import('../types.d.ts').TransformLimits} */
const DEFAULT_LIMITS = { minScale: 0.2, maxScale: 10, allowRotation: false }

// Compatible independently evaluated modules cooperate only while their
// owner document has open dialogs or is retiring one. The protocol is
// versioned; entries expose closure capabilities rather than private brands.
const dialogStackKey = Symbol.for('@shelamkoff/cropper/dialog-stack/v1')
const fallbackDialogStates = new WeakMap()

function dialogState(document, create = false) {
    const fallback = fallbackDialogStates.get(document)
    if (fallback) return fallback
    const descriptor = Object.getOwnPropertyDescriptor(document, dialogStackKey)
    const shared = descriptor?.value
    if (shared?.version === 1) return shared
    if (!create) return undefined

    const state = { version: 1, dialogs: [], handler: null, retiring: 0, retiringFocus: new WeakMap() }
    // Preserve same-module behavior in partial/non-extensible documents
    // without replacing a host-owned property or a different protocol.
    if (!descriptor) {
        try {
            Object.defineProperty(document, dialogStackKey, { value: state, configurable: true })
            return state
        } catch { /* use the local fallback */ }
    }
    fallbackDialogStates.set(document, state)
    return state
}

function releaseDialogState(document, state) {
    if (state.dialogs.length || state.handler || state.retiring) return
    if (fallbackDialogStates.get(document) === state) fallbackDialogStates.delete(document)
    if (Object.getOwnPropertyDescriptor(document, dialogStackKey)?.value === state) {
        try { delete document[dialogStackKey] } catch { /* host changed the property */ }
    }
}

/** Local retirement also preserves same-module focus across DOM adoption. */
const retiringFocus = new WeakMap()

/** Preserve the host opener when a custom cleanup opens a successor modal. */
function restorationTarget(element, document) {
    const shared = dialogState(document)?.retiringFocus
    let target = element
    const visited = new Set()
    for (let node = target; node;) {
        const retirement = retiringFocus.has(node) ? retiringFocus : shared?.has(node) ? shared : null
        if (retirement) {
            // A host can have moved the previous opener into a closing dialog.
            if (visited.has(node)) return null
            visited.add(node)
            target = retirement.get(node)
            node = target
        } else {
            node = node.parentNode ?? node.host
        }
    }
    return target
}

let nextDialogId = 0
let dialogNamespace

/** Separate copies can open in disconnected hosts before their trees meet. */
function createDialogId() {
    if (dialogNamespace === undefined) {
        const words = new Uint32Array(4)
        try {
            if (!globalThis.crypto?.getRandomValues) throw new Error('random source unavailable')
            globalThis.crypto.getRandomValues(words)
        } catch {
            // Partial DOM environments may not have native random values.
            for (let index = 0; index < words.length; index++) words[index] = Math.random() * 0x100000000
        }
        dialogNamespace = Array.from(words, word => word.toString(16).padStart(8, '0')).join('')
    }
    return `oe-cropper-dialog-${dialogNamespace}-${++nextDialogId}`
}

/** Look in the actual destination tree, including a detached element root. */
function hasIdCollision(document, tree, id, owner) {
    const found = document.getElementById(id)
    if (found && found !== owner) return true
    if (tree === document) return false
    if (tree.getElementById) {
        const local = tree.getElementById(id)
        return !!local && local !== owner
    }
    return tree.id === id && tree !== owner
        || Array.from(tree.querySelectorAll?.('[id]') ?? []).some(element => element.id === id && element !== owner)
}

/** @param {Document} document */
function topDialog(document) {
    const dialogs = dialogState(document)?.dialogs
    return dialogs?.[dialogs.length - 1]
}

/** Resolve focus in the same tree as the controls, including shadow roots. */
function activeElementFor(element) {
    const root = /** @type {Document | ShadowRoot} */ (element.getRootNode())
    return root.activeElement ?? element.ownerDocument.activeElement
}

/** Include controls hosted inside an open shadow tree of the owning dialog. */
function containsFocus(container, element) {
    for (let node = element; node; node = node.getRootNode().host) {
        if (container.contains(node)) return true
    }
    return false
}

/**
 * The modal manually traverses positive tab stops. Native named radios in the
 * same form are one sequential stop, not one stop per input. Ordinary-only
 * groups retain native Tab traversal. The candidates share the dialog's tree.
 * @param {HTMLElement[]} ordered
 * @param {Element | null} active
 */
function skippedRadioStops(ordered, active, includeOrdinary = false, backward = false) {
    const forms = new Map()
    for (const element of ordered) {
        if (!element.matches('input[type="radio"]')) continue
        const radio = /** @type {HTMLInputElement} */ (element)
        if (!radio.name) continue
        let names = forms.get(radio.form)
        if (!names) forms.set(radio.form, names = new Map())
        let group = names.get(radio.name)
        if (!group) names.set(radio.name, group = [])
        group.push(radio)
    }
    const skipped = new Set()
    for (const names of forms.values()) {
        for (const group of names.values()) {
            if (!includeOrdinary && !group.some(control => control.tabIndex > 0)) continue
            // Prefer the currently checked eligible member. Without one,
            // retain a focused member or the first in sequential order.
            const stop = group.find(control => control.checked)
                ?? (group.includes(active) ? active : backward ? group[group.length - 1] : group[0])
            for (const control of group) if (control !== stop) skipped.add(control)
        }
    }
    return skipped
}

const SHADOW_TAB_CANDIDATE = 'button, input, select, textarea, a[href], area[href], summary, iframe, audio[controls], video[controls], [contenteditable], [tabindex]'

/**
 * Identify entry/exit boundaries of a managed positive open Shadow DOM scope.
 * The browser still handles Tab between its internal stops. Nested open scopes
 * and assigned slots occupy their own place in the containing native sequence.
 */
function shadowBoundaryStops(elements, eligible, implicit, active, backward) {
    const entries = []
    const visit = element => {
        if (element.closest('[hidden], [inert]')) return
        const shadow = element.shadowRoot
        const slot = element.localName === 'slot'
        if (shadow || slot) {
            if (element.hasAttribute('tabindex') && element.tabIndex < 0) return
            const assigned = slot ? element.assignedElements?.({ flatten: true }) : null
            const children = shadow?.children ?? (assigned?.length ? assigned : element.children)
            const nested = shadowBoundaryStops(children, eligible, implicit, active, backward)
            const self = eligible(element) && !shadow?.delegatesFocus ? [element] : []
            if (self.length || nested.length) entries.push({ index: Math.max(0, element.tabIndex), stops: [...self, ...nested] })
            return
        }
        const previousCount = entries.length
        if (element.matches(SHADOW_TAB_CANDIDATE) && eligible(element)) {
            entries.push({ index: Math.max(0, element.tabIndex), stops: [element], control: element })
        }
        for (const child of element.children) visit(child)
        // Some browsers make a scroll region with no sequentially focusable
        // descendants a native stop even though tabIndex still reports -1.
        if (entries.length === previousCount && implicit(element)) entries.push({ index: 0, stops: [element] })
    }
    for (const element of elements) visit(element)
    const order = entry => entry.index > 0 ? entry.index : Infinity
    entries.sort((a, b) => order(a) - order(b))
    const controls = entries.flatMap(entry => entry.control ? [entry.control] : [])
    const skipped = skippedRadioStops(controls, active, true, backward)
    return entries.flatMap(entry => skipped.has(entry.control) ? [] : entry.stops)
}

/** @param {KeyboardEvent} event */
function handleDocumentKeydown(event, openDialogs) {
    const dialog = openDialogs[openDialogs.length - 1]
    if (!dialog || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
        event.preventDefault()
        dialog.cancel()
        return
    }
    if (event.key !== 'Tab') return

    const root = dialog.element.querySelector('.oe-cropper-dialog')
    if (!root) return
    const view = root.ownerDocument.defaultView
    const hasLayout = root.getClientRects().length > 0
    const visibleControl = element => {
        if (element.matches(':disabled') || element.closest('[hidden], [inert]')) return false
        const style = view?.getComputedStyle(element)
        return !(hasLayout && element.getClientRects().length === 0) && style?.display !== 'none'
            && !['hidden', 'collapse'].includes(style?.visibility)
    }
    const eligible = element => element.tabIndex >= 0 && visibleControl(element)
    // Native editing hosts without an explicit tabindex are sequential stops
    // even though their tabIndex getter can be -1. Nested editable regions are not.
    const shadowEligible = element => eligible(element) || !element.hasAttribute('tabindex')
        && element.isContentEditable && !element.parentElement?.isContentEditable && visibleControl(element)
    const allCandidates = [...root.querySelectorAll('button, input, [tabindex]')].filter(eligible)
    // Slotted light descendants of a positive shadow host belong to its own
    // native scope, not an additional top-level positive/ordinary stop.
    const shadowHosts = allCandidates.filter(element => element.tabIndex > 0 && element.shadowRoot)
    const candidates = allCandidates.filter(element => !shadowHosts.some(host => host !== element && host.contains(element)))
    const positiveCandidates = candidates.filter(element => element.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex)
    const ordinaryCandidates = candidates.filter(element => element.tabIndex === 0)
    const active = activeElementFor(root)
    const deepestFocus = () => {
        let element = activeElementFor(root)
        while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
        return element
    }
    const deepActive = deepestFocus()
    const implicitStops = new Set()
    const implicitScrollable = element => {
        if (element.hasAttribute('tabindex') || element.tabIndex >= 0 || element.isContentEditable) return false
        const horizontal = element.scrollWidth > element.clientWidth
        const vertical = element.scrollHeight > element.clientHeight
        if (!horizontal && !vertical || !visibleControl(element)) return false
        const style = view?.getComputedStyle(element)
        const scrollable = overflow => overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay'
        if (!(horizontal && scrollable(style?.overflowX) || vertical && scrollable(style?.overflowY))) return false
        implicitStops.add(element)
        return true
    }
    const scopeStops = host => host?.shadowRoot
        ? shadowBoundaryStops(host.shadowRoot.children, shadowEligible, implicitScrollable, deepActive, event.shiftKey) : []
    const skipped = skippedRadioStops([...positiveCandidates, ...ordinaryCandidates], active)
    const positive = positiveCandidates.filter(element => !skipped.has(element))
    const ordinary = ordinaryCandidates.filter(element => !skipped.has(element))
    const focusable = [...positive, ...ordinary]
    if (focusable.length === 0) {
        event.preventDefault()
        /** @type {HTMLElement} */ (root).focus({ preventScroll: true })
        return
    }

    const first = /** @type {HTMLElement} */ (focusable[0])
    const last = /** @type {HTMLElement} */ (focusable[focusable.length - 1])
    // In a constrained, scrollable dialog, wrapping focus must also reveal
    // the destination. Ordinary dialogs retain their no-scroll behavior.
    const focusControl = control => {
        const style = root.ownerDocument.defaultView?.getComputedStyle(root)
        const scrollable = (root.scrollHeight > root.clientHeight && ['auto', 'scroll'].includes(style?.overflowY))
            || (root.scrollWidth > root.clientWidth && ['auto', 'scroll'].includes(style?.overflowX))
        const optional = implicitStops.has(control)
        const before = optional ? deepestFocus() : null
        control.focus({ preventScroll: !scrollable })
        if (!optional) return true
        // Implicit native scroll stops are a browser capability, not a
        // tabindex we assign. If focus fails, continue to the next boundary.
        // Respect deliberate focus redirection by a host callback as well.
        const after = deepestFocus()
        return after === control || after !== before
    }
    const focusBoundary = control => {
        const visited = new Set()
        while (control && !visited.has(control)) {
            visited.add(control)
            const internalStops = control.tabIndex > 0 ? scopeStops(control) : []
            // Forward entry visits a nondelegating host itself; reverse entry
            // visits the last native control. Try optional implicit stops in
            // sequence without leaving the modal on browsers lacking support.
            if (!internalStops.length || !event.shiftKey && !control.shadowRoot?.delegatesFocus) {
                focusControl(control)
                return
            }
            const ordered = event.shiftKey ? [...internalStops].reverse() : internalStops
            if (ordered.some(focusControl)) return
            if (!control.shadowRoot?.delegatesFocus) { focusControl(control); return }
            const index = focusable.indexOf(control)
            if (index < 0) break
            control = focusable[(index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]
        }
        focusControl(root)
    }
    const managedActive = positiveCandidates.includes(active) ? active
        : positiveCandidates.find(host => host.shadowRoot && host.contains(active))
    const activePositiveIndex = positiveCandidates.indexOf(managedActive)
    if (positive.length || activePositiveIndex >= 0) {
        // Positive tab stops are visited before the ordinary DOM sequence.
        // Native navigation among them may otherwise enter unrelated host
        // controls with an interleaved positive tabindex. Keep that segment
        // explicitly inside the topmost dialog, then let ordinary Tab work.
        if (active === root || !root.contains(active)) {
            event.preventDefault()
            focusBoundary(event.shiftKey ? last : first)
            return
        }
        if (activePositiveIndex >= 0) {
            const internalStops = scopeStops(managedActive)
            const innerIndex = internalStops.indexOf(deepActive)
            if (internalStops.length && managedActive.shadowRoot) {
                const remaining = event.shiftKey ? internalStops.slice(0, Math.max(0, innerIndex)).reverse()
                    : deepActive === managedActive ? internalStops : innerIndex >= 0 ? internalStops.slice(innerIndex + 1) : []
                // A definite internal stop or the nondelegating host guarantees
                // native traversal stays within this scope. Optional tail stops
                // alone need a guarded focus attempt at the modal boundary.
                if (event.shiftKey && innerIndex >= 0 && !managedActive.shadowRoot.delegatesFocus
                    || remaining.some(control => !implicitStops.has(control))) return
                if (remaining.length) {
                    event.preventDefault()
                    if (remaining.some(focusControl)) return
                }
            }
            event.preventDefault()
            // A host can programmatically focus a skipped radio. Continue
            // from its actual position without escaping to a host tab stop.
            const ordered = event.shiftKey
                ? positiveCandidates.slice(0, activePositiveIndex).reverse()
                : positiveCandidates.slice(activePositiveIndex + 1)
            const target = ordered.find(element => !skipped.has(element))
                ?? (event.shiftKey ? last : ordinary[0] ?? first)
            focusBoundary(target)
            return
        }
        if (event.shiftKey && active === ordinary[0]) {
            event.preventDefault()
            focusBoundary(positive[positive.length - 1])
        } else if (!event.shiftKey && active === last) {
            event.preventDefault()
            focusBoundary(first)
        }
        return
    }
    if (event.shiftKey && (active === first || active === root || !root.contains(active))) {
        event.preventDefault()
        focusBoundary(last)
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault()
        focusBoundary(first)
    }
}

/** Register one compatible stack entry in the owner's document. */
function registerOpenDialog(dialog, document) {
    const state = dialogState(document, true)
    state.dialogs.push(dialog)
    if (state.handler) return

    // Publish the entry and handler before native registration. A synchronous
    // abort or successor can retire or replace the handler during the call.
    const handler = event => handleDocumentKeydown(event, state.dialogs)
    state.handler = handler
    try {
        document.addEventListener('keydown', handler)
    } finally {
        if (dialogState(document) !== state || state.handler !== handler) {
            document.removeEventListener('keydown', handler)
        }
    }
}

/** Remove one stack entry; return whether it was the topmost dialog. */
function unregisterOpenDialog(dialog, document) {
    const state = dialogState(document)
    if (!state) return false
    const openDialogs = state.dialogs
    const index = openDialogs.lastIndexOf(dialog)
    if (index === -1) return false
    const wasTop = index === openDialogs.length - 1
    openDialogs.splice(index, 1)
    if (openDialogs.length === 0 && state.handler) {
        const handler = state.handler
        state.handler = null
        document.removeEventListener('keydown', handler)
    }
    releaseDialogState(document, state)
    return wasTop
}

/**
 * Owned modal UI session for Cropper.
 *
 * Construction only creates detached UI state. `open()` owns image loading,
 * mounting and global listeners, while `cancel()` and `destroy()` always
 * settle `result` and release every owned resource.
 */
export class CropperDialog {
    /** @type {import('../types.d.ts').CropperSource | null} */ #source
    /** @type {import('../types.d.ts').CropperDialogOptions} */ #options
    /** @type {Document} */ #ownerDocument
    /** @type {HTMLElement} */ #overlay
    /** @type {HTMLElement} */ #dialog
    /** @type {HTMLElement | null} */ #title = null
    /** @type {string} */ #generatedId
    /** @type {HTMLElement} */ #cropperContainer
    /** @type {HTMLButtonElement} */ #cancelButton
    /** @type {HTMLButtonElement} */ #confirmButton
    /** @type {Cropper | null} */ #cropper = null
    /** @type {Toolbar | null} */ #toolbar = null
    /** @type {(result: Blob | null) => void} */ #resolve
    /** @type {import('../types.d.ts').CropperDialogState} */ #state = 'idle'
    /** @type {boolean} */ #settled = false
    /** @type {boolean} */ #confirming = false
    /** @type {HTMLElement | null} */ #previousFocus = null
    #stackEntry = null
    /** @type {AbortSignal | null} */ #signal = null
    /** @type {(() => void) | null} */ #abortHandler = null
    /** @type {AbortController} */ #listenerController
    /** @type {import('../types.d.ts').TransformLimits} */ #limits

    /** @type {Promise<Blob | null>} */ result

    /**
     * @param {import('../types.d.ts').CropperSource} source
     * @param {import('../types.d.ts').CropperDialogOptions} [opts]
     */
    constructor(source, opts = {}) {
        // The viewport and output can depend on layout measured just before open().
        opts = readOptions(opts, ['toolbar', 'confirmText', 'cancelText', 'title', 'signal'], ['limits', 'locale'])
        const document = resolveOwnerDocument(opts.ownerDocument, undefined, source)
        this.#ownerDocument = document
        this.#listenerController = new document.defaultView.AbortController()
        this.#source = source
        this.#options = { ...opts, ownerDocument: document }
        this.result = new Promise(resolve => { this.#resolve = resolve })

        const limits = { ...DEFAULT_LIMITS, ...opts.limits }
        if (!Number.isFinite(limits.minScale) || !Number.isFinite(limits.maxScale)
            || limits.minScale <= 0 || limits.maxScale < limits.minScale) {
            throw new RangeError('limits must satisfy 0 < minScale <= maxScale')
        }
        if (typeof limits.allowRotation !== 'boolean') {
            throw new TypeError('limits.allowRotation must be a boolean')
        }
        this.#limits = limits
        const dialogId = this.#generatedId = createDialogId()
        const titleId = `${dialogId}-title`

        this.#overlay = document.createElement('div')
        this.#overlay.className = 'oe-cropper-overlay'
        if (opts.theme === 'light') this.#overlay.classList.add('oe-theme-light')

        this.#dialog = document.createElement('div')
        this.#dialog.id = dialogId
        this.#dialog.className = 'oe-cropper-dialog'
        this.#dialog.setAttribute('role', 'dialog')
        this.#dialog.setAttribute('aria-modal', 'true')
        this.#dialog.tabIndex = -1

        const titleText = opts.title ?? opts.locale?.title ?? 'Crop image'
        if (typeof titleText === 'string' ? titleText.trim() !== '' : titleText) {
            const title = this.#title = document.createElement('div')
            title.id = titleId
            title.className = 'oe-cropper-title'
            title.textContent = titleText
            this.#dialog.setAttribute('aria-labelledby', titleId)
            this.#dialog.appendChild(title)
        } else {
            const fallbackTitle = opts.locale?.title
            this.#dialog.setAttribute('aria-label',
                typeof fallbackTitle === 'string' && fallbackTitle.trim() ? fallbackTitle : 'Crop image')
        }

        this.#cropperContainer = document.createElement('div')
        this.#cropperContainer.className = 'oe-cropper-container'
        this.#dialog.appendChild(this.#cropperContainer)

        if (opts.toolbar !== false) {
            this.#toolbar = new Toolbar({ limits, locale: opts.locale, ownerDocument: document })
            this.#toolbar.onAction = (action, value) => this.#handleToolbarAction(action, value)
            this.#toolbar.setDisabled(true)
            this.#dialog.appendChild(this.#toolbar.element)
        }

        const buttons = document.createElement('div')
        buttons.className = 'oe-cropper-btns'

        this.#cancelButton = document.createElement('button')
        this.#cancelButton.type = 'button'
        this.#cancelButton.className = 'oe-cropper-btn oe-cropper-btn--cancel'
        this.#cancelButton.textContent = actionLabel(opts.cancelText, opts.locale?.cancel, 'Cancel')
        this.#cancelButton.addEventListener('click', () => this.cancel(), {
            signal: this.#listenerController.signal,
        })

        this.#confirmButton = document.createElement('button')
        this.#confirmButton.type = 'button'
        this.#confirmButton.className = 'oe-cropper-btn oe-cropper-btn--confirm'
        this.#confirmButton.textContent = actionLabel(opts.confirmText, opts.locale?.confirm, 'Apply')
        this.#confirmButton.disabled = true
        this.#confirmButton.addEventListener('click', () => { void this.#handleConfirm() }, {
            signal: this.#listenerController.signal,
        })

        buttons.append(this.#cancelButton, this.#confirmButton)
        this.#dialog.appendChild(buttons)
        this.#overlay.appendChild(this.#dialog)

        this.#overlay.addEventListener('click', event => {
            if (event.target === this.#overlay) this.cancel()
        }, { signal: this.#listenerController.signal })

        if (opts.signal) {
            this.#signal = opts.signal
            this.#abortHandler = () => this.cancel()
            if (opts.signal.aborted) {
                this.cancel()
            } else {
                opts.signal.addEventListener('abort', this.#abortHandler, { once: true })
            }
        }
    }

    /** Detached or mounted overlay element. */
    get element() { return this.#overlay }

    /** Current lifecycle state. */
    get state() { return this.#state }

    /**
     * Mount the dialog. Repeated calls while open are no-ops.
     * @param {HTMLElement} [container]
     * @returns {this}
     */
    open(container = this.#ownerDocument.body) {
        if (this.#state === 'destroyed') {
            throw new Error('CropperDialog is destroyed')
        }
        if (this.#state !== 'idle') return this

        const document = this.#ownerDocument
        if (!isHTMLElement(container) || container.ownerDocument !== document) {
            throw new TypeError('CropperDialog container must be an HTMLElement in ownerDocument')
        }
        this.#ensureUniqueIds(container)
        let active = activeElementFor(container)
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
        this.#previousFocus = isHTMLElement(active) ? restorationTarget(active, document) : null
        const entry = this.#stackEntry ??= this.#createStackEntry()
        // A connection callback can open another dialog or settle this one.
        this.#state = 'open'
        try {
            registerOpenDialog(entry, document)
            if (this.#settled) return this
            container.appendChild(this.#overlay)
        } catch (error) {
            if (!this.#settled) {
                unregisterOpenDialog(entry, document)
                this.#previousFocus = null
                this.#state = 'idle'
            }
            // The host may have inserted the overlay before throwing.
            if (this.#overlay.parentNode === container) this.#overlay.remove()
            throw error
        }
        if (this.#settled) {
            // Cancellation can run before a host hook finishes the insertion.
            this.#overlay.remove()
            return this
        }

        try {
            this.#initializeCropper()
        } catch (error) {
            this.#finish(null, 'destroyed')
            throw error
        }

        queueMicrotask(() => {
            if (this.#state !== 'open' || topDialog(document) !== entry) return
            this.#dialog.focus({ preventScroll: true })
        })
        return this
    }

    #createStackEntry() {
        const owner = this
        return Object.freeze({
            element: this.#overlay,
            panel: this.#dialog,
            cancel: () => owner.cancel(),
            get previousFocus() { return owner.#previousFocus },
            set previousFocus(element) { owner.#previousFocus = element },
        })
    }

    #ensureUniqueIds(container) {
        const tree = container.getRootNode()
        const document = this.#ownerDocument
        const title = this.#title && this.#dialog.contains(this.#title) ? this.#title : null
        const ownedDialog = this.#dialog.id === this.#generatedId
        const ownedTitle = title?.id === `${this.#generatedId}-title`
        const taken = (id, owner) => hasIdCollision(document, tree, id, owner)
        if (!(ownedDialog && taken(this.#dialog.id, this.#dialog)
            || ownedTitle && taken(title.id, title))) return

        let next
        do { next = createDialogId() }
        while (taken(next, this.#dialog) || ownedTitle && taken(`${next}-title`, title))
        this.#generatedId = next
        if (ownedDialog) this.#dialog.id = next
        if (ownedTitle) {
            const previous = title.id
            title.id = `${next}-title`
            const references = this.#dialog.getAttribute('aria-labelledby')?.trim().split(/\s+/)
            // Preserve explicit aria-label and independent authored references.
            // Replace only the token naming this dialog's own visible title.
            if (references?.includes(previous)) {
                this.#dialog.setAttribute('aria-labelledby',
                    references.map(id => id === previous ? title.id : id).join(' '))
            }
        }
    }

    #initializeCropper() {
        const source = this.#source
        if (source === null) throw new Error('CropperDialog source is unavailable')
        const {
            confirmText: _confirmText,
            cancelText: _cancelText,
            title: _title,
            signal: _signal,
            toolbar: _toolbar,
            ...cropperOptions
        } = this.#options
        const cropper = new Cropper({
            ...cropperOptions,
            source,
            container: this.#cropperContainer,
        })
        // Deferred configuration can synchronously close the dialog during
        // construction. Retire the local instance before publishing ownership.
        if (this.#settled) {
            cropper.destroy()
            return
        }
        this.#cropper = cropper
        this.#source = null
        this.#options = {}

        cropper.once('ready', () => {
            if (this.#cropper !== cropper || this.#state !== 'open' || this.#settled) return
            this.#confirmButton.disabled = false
            this.#toolbar?.setDisabled(false)
            this.#toolbar?.updateScale(cropper.getTransform().scale)
        })
        cropper.once('error', () => {
            if (this.#cropper === cropper && !this.#settled) this.#finish(null, 'closed')
        })

        if (this.#toolbar) {
            cropper.on('change', ({ transform }) => {
                this.#toolbar?.updateScale(transform.scale)
            })
        }
    }

    /** Cancel and resolve `result` with `null`. */
    cancel() {
        this.#finish(null, 'closed')
    }

    /**
     * Release the session. If it is still pending, `result` resolves with null.
     * Safe to call repeatedly and after normal completion.
     */
    destroy() {
        if (this.#state === 'destroyed') return
        if (this.#settled) {
            this.#state = 'destroyed'
            return
        }
        this.#finish(null, 'destroyed')
    }

    async #handleConfirm() {
        if (!this.#cropper?.ready || this.#settled || this.#confirming) return
        this.#confirming = true
        this.#cancelButton.disabled = true
        this.#confirmButton.disabled = true
        try {
            const blob = await this.#cropper.crop()
            this.#finish(blob, 'closed')
        } catch {
            this.#finish(null, 'closed')
        } finally {
            this.#confirming = false
            if (!this.#settled) {
                this.#cancelButton.disabled = false
                this.#confirmButton.disabled = false
            }
        }
    }

    /**
     * @param {string} action
     * @param {number} [value]
     */
    #handleToolbarAction(action, value) {
        if (!this.#cropper || this.#settled) return

        const transform = this.#cropper.getTransform()
        const step = 0.1
        const rotateStep = 15
        const { x: cx, y: cy } = getViewportCenter(this.#cropper)

        switch (action) {
            case 'zoomIn': {
                const scale = clamp(transform.scale + step, this.#limits.minScale, this.#limits.maxScale)
                const ratio = scale / transform.scale
                this.#cropper.setTransform({ scale, x: cx - (cx - transform.x) * ratio, y: cy - (cy - transform.y) * ratio })
                break
            }
            case 'zoomOut': {
                const scale = clamp(transform.scale - step, this.#limits.minScale, this.#limits.maxScale)
                const ratio = scale / transform.scale
                this.#cropper.setTransform({ scale, x: cx - (cx - transform.x) * ratio, y: cy - (cy - transform.y) * ratio })
                break
            }
            case 'zoom': {
                if (value === undefined) break
                const scale = clamp(value, this.#limits.minScale, this.#limits.maxScale)
                const ratio = scale / transform.scale
                this.#cropper.setTransform({ scale, x: cx - (cx - transform.x) * ratio, y: cy - (cy - transform.y) * ratio })
                break
            }
            case 'rotateLeft':
                this.#cropper.setTransform({ rotation: transform.rotation - rotateStep })
                break
            case 'rotateRight':
                this.#cropper.setTransform({ rotation: transform.rotation + rotateStep })
                break
            case 'reset':
                this.#cropper.reset()
                break
        }
    }

    /**
     * @param {Blob | null} result
     * @param {'closed' | 'destroyed'} finalState
     */
    #finish(result, finalState) {
        if (this.#settled) return
        this.#settled = true

        const previousFocus = this.#previousFocus
        this.#previousFocus = null
        // DOM adoption can change the overlay's document after registration.
        const document = this.#ownerDocument
        const state = dialogState(document)
        // Keep the shared retirement map available while custom cleanup may
        // synchronously open a successor, even if this was the last entry.
        if (state) state.retiring++
        try {
            const openDialogs = state?.dialogs ?? []
            const wasTop = unregisterOpenDialog(this.#stackEntry, document)
            const nextDialog = topDialog(document)
            // A surviving dialog can have been opened from a control inside this
            // one. Transfer its restoration target before removing that control.
            for (const dialog of openDialogs) {
                if (containsFocus(this.#overlay, dialog.previousFocus)) {
                    dialog.previousFocus = previousFocus
                }
            }
            this.#state = finalState

            if (this.#signal && this.#abortHandler) {
                this.#signal.removeEventListener('abort', this.#abortHandler)
            }
            this.#signal = null
            this.#abortHandler = null
            this.#listenerController.abort()

            // A custom shape/interaction cleanup can open a successor while the
            // focused control still belongs to this retiring overlay. Resolve its
            // opener at open(), before removal also detaches the control itself.
            retiringFocus.set(this.#overlay, previousFocus)
            state?.retiringFocus.set(this.#overlay, previousFocus)
            try {
                this.#cropper?.destroy()
                this.#cropper = null
                this.#source = null
                this.#options = {}
                this.#toolbar?.destroy()
                this.#toolbar = null
                this.#overlay.remove()
            } finally {
                retiringFocus.delete(this.#overlay)
                state?.retiringFocus.delete(this.#overlay)
            }

            const nextDialogFocus = nextDialog?.panel
            if (wasTop) {
                queueMicrotask(() => {
                    if (topDialog(document) !== nextDialog) return
                    // Resume the exact control that invoked this dialog whenever
                    // it is still within the surviving modal (or the final host).
                    if (previousFocus?.isConnected
                        && (!nextDialogFocus || containsFocus(nextDialogFocus, previousFocus))) {
                        previousFocus.focus({ preventScroll: true })
                        if (activeElementFor(previousFocus) === previousFocus) return
                    }
                    // Failed focus on a disabled or removed control must not
                    // leave the keyboard outside the still-open modal.
                    if (nextDialogFocus?.isConnected && topDialog(document) === nextDialog) {
                        nextDialogFocus.focus({ preventScroll: true })
                    }
                })
            }

            this.#resolve(result)
        } finally {
            if (state) {
                state.retiring--
                releaseDialogState(document, state)
            }
        }
    }
}
