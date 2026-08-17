class TestResizeObserver {
  constructor(_callback: ResizeObserverCallback) {}

  disconnect() {}

  observe(_target: Element) {}

  unobserve(_target: Element) {}
}

if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = TestResizeObserver;
}
