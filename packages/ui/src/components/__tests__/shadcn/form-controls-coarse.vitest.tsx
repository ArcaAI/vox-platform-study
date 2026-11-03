import * as React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Input } from '@/components/shadcn/input';
import { Textarea } from '@/components/shadcn/textarea';
import { Select, SelectTrigger, SelectValue } from '@/components/shadcn/select';
import { InputGroup, InputGroupInput } from '@/components/shadcn/input-group';
import { Switch } from '@/components/shadcn/switch';
import { Checkbox } from '@/components/shadcn/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';

// TASK-1142 L1: AC-2 (OD-1) — 44px touch targets for form controls on coarse pointers.

const classesOf = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

describe('Input coarse-pointer height', () => {
  it('keeps h-9 and adds pointer-coarse:h-11', () => {
    const { container } = render(<Input />);
    const c = classesOf(container.querySelector('[data-slot="input"]'));
    expect(c).toContain('h-9');
    expect(c).toContain('pointer-coarse:h-11');
  });

  it('keeps pointer-coarse:h-11 when a caller overrides the fine height with h-8', () => {
    const { container } = render(<Input className="h-8" />);
    const c = classesOf(container.querySelector('[data-slot="input"]'));
    expect(c).toContain('h-8');
    expect(c).not.toContain('h-9');
    expect(c).toContain('pointer-coarse:h-11');
  });
});

describe('SelectTrigger coarse-pointer height', () => {
  const trigger = (props: React.ComponentProps<typeof SelectTrigger>) => {
    const { container } = render(
      <Select>
        <SelectTrigger {...props}>
          <SelectValue />
        </SelectTrigger>
      </Select>,
    );
    return classesOf(container.querySelector('[data-slot="select-trigger"]'));
  };

  it('default size reaches 44px on coarse', () => {
    const c = trigger({});
    expect(c).toContain('data-[size=default]:h-9');
    expect(c).toContain('data-[size=default]:pointer-coarse:h-11');
  });

  it('sm size also reaches 44px on coarse and keeps fine h-7', () => {
    const c = trigger({ size: 'sm' });
    expect(c).toContain('data-[size=sm]:h-7');
    expect(c).toContain('data-[size=sm]:pointer-coarse:h-11');
  });

  it('keeps the coarse class when a caller passes h-8', () => {
    const c = trigger({ className: 'h-8' });
    expect(c).toContain('h-8');
    expect(c).toContain('data-[size=default]:pointer-coarse:h-11');
    expect(c).toContain('data-[size=sm]:pointer-coarse:h-11');
  });
});

describe('Textarea coarse-pointer min-height', () => {
  it('keeps min-h-16 (>= 44px already) and never drops below 44px on coarse', () => {
    const { container } = render(<Textarea />);
    const c = classesOf(container.querySelector('[data-slot="textarea"]'));
    expect(c).toContain('min-h-16');
    expect(c).toContain('pointer-coarse:min-h-11');
  });
});

describe('Switch / Checkbox / RadioGroupItem coarse hit area', () => {
  const expectHitArea = (c: string[], inset: string[]) => {
    expect(c).toContain('relative');
    expect(c).toContain('pointer-coarse:after:absolute');
    for (const i of inset) expect(c).toContain(i);
  };

  it('Switch default and sm keep their visual size and gain a pseudo-element hit area', () => {
    for (const size of ['default', 'sm'] as const) {
      const { container, unmount } = render(<Switch size={size} />);
      const c = classesOf(container.querySelector('[data-slot="switch"]'));
      expect(c).toContain(size === 'sm' ? 'data-[size=sm]:h-3.5' : 'data-[size=default]:h-[1.15rem]');
      expectHitArea(c, ['pointer-coarse:after:-inset-x-3', 'pointer-coarse:after:-inset-y-4']);
      unmount();
    }
  });

  it('Checkbox keeps size-4 and gains a hit area', () => {
    const { container } = render(<Checkbox />);
    const c = classesOf(container.querySelector('[data-slot="checkbox"]'));
    expect(c).toContain('size-4');
    expect(c).not.toContain('pointer-coarse:size-11');
    expectHitArea(c, ['pointer-coarse:after:-inset-3.5']);
  });

  it('RadioGroupItem keeps size-4 and gains a hit area', () => {
    const { container } = render(
      <RadioGroup>
        <RadioGroupItem value="a" />
      </RadioGroup>,
    );
    const c = classesOf(container.querySelector('[data-slot="radio-group-item"]'));
    expect(c).toContain('size-4');
    expectHitArea(c, ['pointer-coarse:after:-inset-3.5']);
  });
});

describe('InputGroup stays aligned with a 44px Input on coarse', () => {
  it('wrapper reaches h-11 and auto-height cases stay auto', () => {
    const { container } = render(
      <InputGroup>
        <InputGroupInput />
      </InputGroup>,
    );
    const c = classesOf(container.querySelector('[data-slot="input-group"]'));
    expect(c).toContain('h-9');
    expect(c).toContain('pointer-coarse:h-11');
    expect(c).toContain('pointer-coarse:has-[>textarea]:h-auto');
    expect(c).toContain('pointer-coarse:has-[>[data-align=block-start]]:h-auto');
    expect(c).toContain('pointer-coarse:has-[>[data-align=block-end]]:h-auto');
    expect(classesOf(container.querySelector('[data-slot="input-group-control"]'))).toContain('pointer-coarse:h-11');
  });
});
