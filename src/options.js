const nestedFields = {
    viewportSize: ['width', 'height'],
    shape: ['type', 'aspectRatio'],
    output: ['width', 'height', 'format', 'quality', 'fillColor'],
    limits: ['minScale', 'maxScale', 'allowRotation'],
    initialTransform: ['x', 'y', 'scale', 'rotation'],
    locale: ['confirm', 'cancel', 'title', 'zoomIn', 'zoomOut', 'rotateLeft', 'rotateRight', 'reset', 'viewportLabel'],
}

const sharedFields = [
    'ownerDocument', 'interactions', 'shapeStrategy', 'customInteractions', 'theme',
    ...Object.keys(nestedFields),
]

// These partial constructor records override defaults only for supplied values.
const defaultedRecords = new Set(['limits', 'output', 'initialTransform'])

// Read class accessors and non-enumerable settings once. Missing fields
// must stay absent so that they don't overwrite defaults with undefined.
function pick(input, fields, omitUndefined = false) {
    const result = {}
    for (const key of fields) {
        if (!(key in input)) continue
        const value = input[key]
        if (!omitUndefined || value !== undefined) result[key] = value
    }
    return result
}

export function readTransform(partial) {
    return pick(Object(partial), nestedFields.initialTransform)
}

export function readOptions(input, fields, nested = Object.keys(nestedFields)) {
    const options = pick(input, [...fields, ...sharedFields])
    for (const key of nested) {
        const value = options[key]
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            options[key] = pick(value, nestedFields[key], defaultedRecords.has(key))
        }
    }
    return options
}

/** Choose the first usable action label without stripping deliberate spacing. */
export function actionLabel(...labels) {
    return labels.find(label => typeof label === 'string' && label.trim())
}
