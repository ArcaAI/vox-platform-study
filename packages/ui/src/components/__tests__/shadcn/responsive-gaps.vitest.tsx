import * as React from 'react';
import { render, screen, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buttonVariants } from '@/components/shadcn/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/shadcn/sheet';
import { SidebarProvider, SidebarTrigger } from '@/components/shadcn/sidebar';

// TASK-1141 L1: AC-1 (touch targets), AC-2 (tabs overflow), AC-5 (sheet dvh).

describe('Button coarse-pointer hit areas (AC-1)', () => {
  it.each([
    ['default', 'h-9', 'pointer-coarse:h-11'],
    ['sm', 'h-7', 'pointer-coarse:h-11'],
    ['lg', 'h-11', 'pointer-coarse:h-11'],
    ['xs', 'h-6', 'pointer-coarse:h-11'],
    ['icon', 'size-9', 'pointer-coarse:size-11'],
    ['icon-sm', 'size-7', 'pointer-coarse:size-11'],
    ['icon-xs', 'size-6', 'pointer-coarse:size-11'],
  ] as const)('%s keeps fine size %s and adds %s', (size, fine, coarse) => {
    const classes = buttonVariants({ size }).split(/\s+/);
    expect(classes).toContain(fine);
    expect(classes).toContain(coarse);
  });

  it('SidebarTrigger reaches 44px on coarse pointers and stays size-7 otherwise', () => {
    render(
      <SidebarProvider>
        <SidebarTrigger />
      </SidebarProvider>,
    );
    const trigger = document.querySelector('[data-slot="sidebar-trigger"]')!;
    expect(trigger.className).toContain('size-7');
    expect(trigger.className).toContain('pointer-coarse:size-11');
  });
});

describe('TabsList overflow (AC-2)', () => {
  const renderTabs = (variant: 'default' | 'line' = 'line') =>
    render(
      <Tabs defaultValue="a">
        <TabsList variant={variant}>
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

  it('scrolls inside itself with a hidden scrollbar and cannot be crushed by triggers', () => {
    renderTabs();
    const list = document.querySelector('[data-slot="tabs-list"]')!;
    expect(list.className).toMatch(/max-w-full/);
    expect(list.className).toMatch(/overflow-x-auto/);
    expect(list.className).toMatch(/scrollbar-width:none/);
    expect(list.className).not.toMatch(/(^|\s)justify-center/);
    expect(screen.getByRole('tab', { name: 'A' }).className).toMatch(/(^|\s)min-w-fit/);
  });

  it('keeps the line indicator inside the scroll container', () => {
    renderTabs();
    expect(screen.getByRole('tab', { name: 'A' }).className).not.toContain('bottom-[-5px]');
  });

  it('scrolls the active trigger into view on mount', () => {
    const proto = HTMLElement.prototype;
    const rect = (l: number, r: number) => ({ left: l, right: r, top: 0, bottom: 0, width: r - l, height: 0, x: l, y: 0, toJSON() {} }) as DOMRect;
    const rectSpy = vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.slot === 'tabs-list') return rect(0, 100);
      if (this.getAttribute('role') === 'tab' && this.dataset.state === 'active') return rect(300, 380);
      return rect(0, 0);
    });
    const sw = vi.spyOn(proto, 'scrollWidth', 'get').mockReturnValue(500);
    const cw = vi.spyOn(proto, 'clientWidth', 'get').mockReturnValue(100);

    renderTabs();
    const list = document.querySelector('[data-slot="tabs-list"]') as HTMLElement;
    expect(list.scrollLeft).toBe(280);

    rectSpy.mockRestore();
    sw.mockRestore();
    cw.mockRestore();
    act(() => {});
  });
});

describe('Sheet heights use dvh (AC-5)', () => {
  const open = (side: 'left' | 'right' | 'top' | 'bottom') =>
    render(
      <Sheet open>
        <SheetContent side={side}>
          <SheetTitle>t</SheetTitle>
          <SheetDescription>d</SheetDescription>
        </SheetContent>
      </Sheet>,
    );

  it.each(['left', 'right'] as const)('%s sheet is h-dvh', (side) => {
    open(side);
    const c = document.querySelector('[data-slot="sheet-content"]')!;
    expect(c.className).toContain('h-dvh');
    expect(c.className).not.toMatch(/(^|\s)h-full/);
  });

  it.each(['top', 'bottom'] as const)('%s sheet is capped at max-h-dvh', (side) => {
    open(side);
    expect(document.querySelector('[data-slot="sheet-content"]')!.className).toContain('max-h-dvh');
  });
});
