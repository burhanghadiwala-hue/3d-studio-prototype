// Where the app's own files live, so it also works when hosted in a sub-folder.
export const BASE = new URL(import.meta.env.BASE_URL, document.baseURI).href;
