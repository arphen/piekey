// Newer Node versions have a `localStorage` of their own that is undefined without a storage file, and
// that keeps the test page's from being installed. Put the page's storage back.
const page = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (page) for (const name of ["localStorage", "sessionStorage"] as const) {
  if (!globalThis[name]) Object.defineProperty(globalThis, name, { value: page[name], configurable: true, writable: true });
}
export {};
