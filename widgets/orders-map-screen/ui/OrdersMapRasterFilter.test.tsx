import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OrdersMapRasterFilter } from './OrdersMapRasterFilter';

function transform(matrix: Element, rgba: number[]): number[] {
  const values = matrix.getAttribute('values')!.trim().split(/\s+/).map(Number);
  const output = rgba.map((_, row) => {
    const value = rgba.reduce(
      (sum, channel, column) => sum + channel * values[row * 5 + column],
      0
    );
    return Math.max(0, Math.min(1, value + values[row * 5 + 4]));
  });
  // SVG filter results are stored premultiplied: fully transparent RGB is zero.
  return output[3] === 0 ? [0, 0, 0, 0] : output;
}

function labelOpacity(rgba: number[]): number {
  const { container } = render(<OrdersMapRasterFilter />);
  const palette = container.querySelector('[result="palette"]')!;
  const mask = container.querySelector('[result="label-mask"]')!;
  const input = mask.getAttribute('in') === 'SourceGraphic' ? rgba : transform(palette, rgba);
  return transform(mask, input)[3];
}

const rgb = (hex: string) => [
  ...hex.match(/../g)!.map((channel) => parseInt(channel, 16) / 255),
  1,
];

describe('dark map label contrast', () => {
  it.each(['c0c0c0', 'd0d0d0', 'e0e0e0'])('lifts gray antialiased district text %s', (color) => {
    expect(labelOpacity(rgb(color))).toBeGreaterThan(0.3);
  });

  it.each([
    ['water', 'b8dff5'],
    ['parks', 'dcf3c9'],
    ['roads', 'ffe0a2'],
  ])('does not lighten %s as if it were text', (_, color) => {
    expect(labelOpacity(rgb(color))).toBeLessThan(0.0001);
  });

  it('keeps transparent tile edges transparent', () => {
    expect(labelOpacity([0, 0, 0, 0])).toBe(0);
  });
});
