// Keep the CSS asset address when a dev server prebundles the JS entry.
import stylesheet from '../styles/cropper.css?url'

export * from './exports.js'
export const cropperStylesUrl = new URL(stylesheet, import.meta.url).href
