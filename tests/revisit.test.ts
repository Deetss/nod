// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REVISIT_GAP_MS, useRevisit } from '../web/hooks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
});

describe('useRevisit', () => {
  it('reads once per window return and at most once per 30 s', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    function Host() {
      useRevisit(fn);
      return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(createElement(Host)));

    // Just after load: a focus does not stack another read on the first ones.
    window.dispatchEvent(new Event('focus'));
    expect(fn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(REVISIT_GAP_MS);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(REVISIT_GAP_MS);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fn).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });
});
