import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import GlobalError from '../global-error';
import ConsoleError from '../(console)/error';
import RootError from '../error';

describe('error boundaries (TASK-1180 FE-1)', () => {
  it('global-error renders a document and exposes no error text', () => {
    const html = renderToString(<GlobalError error={Object.assign(new Error('patient Jane Doe'), { digest: 'd1' })} reset={() => {}} />);
    expect(html).toContain('<html');
    expect(html).toContain('Something went wrong');
    expect(html).not.toContain('Jane Doe');
  });

  it('no boundary writes to the console', () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const error = new Error('secret');
    renderToString(<RootError error={error} reset={() => {}} />);
    renderToString(<ConsoleError error={error} reset={() => {}} />);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
