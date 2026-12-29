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

// Read class accessors and non-enumerable settings once. Missing fields
// must stay absent so that they don't overwrite defaults with undefined.
function pick(input, fields) {
    const result = {}
    for (const key of fields) {
        if (key in input) result[key] = input[key]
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
            options[key] = pick(value, nestedFields[key])
        }
    }
    return options
}
