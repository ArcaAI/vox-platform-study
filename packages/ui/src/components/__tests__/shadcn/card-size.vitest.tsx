import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Card, CardContent, CardHeader, CardTitle } from '../../shadcn/card';

describe('Card size', () => {
  it('defaults to the regular density', () => {
    render(<Card>body</Card>);
    const card = screen.getByText('body');
    expect(card.dataset.size).toBe('default');
    expect(card.className).toContain('py-6');
  });

  it('size="sm" tightens the card and its header/content gutters (dense tool screens)', () => {
    render(
      <Card size="sm">
        <CardHeader>
          <CardTitle>Title</CardTitle>
        </CardHeader>
        <CardContent>content</CardContent>
      </Card>,
    );
    const card = screen.getByText('content').closest('[data-slot="card"]') as HTMLElement;
    expect(card.dataset.size).toBe('sm');
    expect(card.className).toContain('data-[size=sm]:py-4');
    expect(screen.getByText('content').className).toContain('group-data-[size=sm]/card:px-4');
    expect((screen.getByText('Title').closest('[data-slot="card-header"]') as HTMLElement).className).toContain('group-data-[size=sm]/card:px-4');
  });
});
