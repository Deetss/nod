import { describe, expect, it } from 'vitest';
import { HUB_USAGE, hubCommand } from '../electron/hub';

describe('hubCommand', () => {
  it('reads nod hub off', () => {
    expect(hubCommand(['nod', 'hub', 'off'])).toEqual({ kind: 'off' });
  });

  it('reads a pairing link past a Chromium switch', () => {
    expect(hubCommand(['nod', '--ozone-platform=headless', 'hub', 'https://h.example.ts.net/pair#code=abcdefgh12'])).toEqual({
      kind: 'link',
      hubUrl: 'https://h.example.ts.net',
      pairUrl: 'https://h.example.ts.net/pair#code=abcdefgh12',
    });
  });

  it('ignores argv without the hub word', () => {
    expect(hubCommand(['nod'])).toBeUndefined();
    expect(hubCommand(['nod', 'pair'])).toBeUndefined();
  });

  it('rejects a missing, extra or non-URL argument', () => {
    expect(hubCommand(['nod', 'hub'])).toEqual({ kind: 'error', error: HUB_USAGE });
    expect(hubCommand(['nod', 'hub', 'a', 'b'])).toEqual({ kind: 'error', error: HUB_USAGE });
    expect(hubCommand(['nod', 'hub', 'not a url'])).toEqual({ kind: 'error', error: HUB_USAGE });
  });

  it('rejects http and names https', () => {
    const cmd = hubCommand(['nod', 'hub', 'http://h.example.ts.net/pair#code=abcdefgh12']);
    expect(cmd?.kind).toBe('error');
    expect(cmd?.kind === 'error' && cmd.error).toContain('https');
  });

  it('rejects a link whose path is not /pair', () => {
    const cmd = hubCommand(['nod', 'hub', 'https://h.example.ts.net/settings#code=abcdefgh12']);
    expect(cmd?.kind).toBe('error');
  });
});
