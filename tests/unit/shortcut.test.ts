import { describe, expect, it } from 'vitest';
import {
  dropReleasedModifiers,
  firesWhileTyping,
  keyName,
  normalizeShortcut,
  sameShortcut,
  shortcutLabel,
  validShortcut,
} from '../../src/shared/shortcut';

describe('shortcut', () => {
  it('names left and right modifiers the same, and other keys by their code', () => {
    expect(keyName({ code: 'ControlRight', key: 'Control' })).toBe('Control');
    expect(keyName({ code: 'AltLeft', key: 'Alt' })).toBe('Alt');
    expect(keyName({ code: 'KeyQ', key: 'a' })).toBe('KeyQ');
    expect(keyName({ code: '', key: 'Shift' })).toBe('Shift');
  });

  it('puts modifiers first and shows readable labels', () => {
    expect(normalizeShortcut(['KeyQ', 'Shift', 'Control', 'Control'])).toEqual(['Control', 'Shift', 'KeyQ']);
    expect(shortcutLabel(['KeyQ', 'Control', 'Shift'])).toBe('Ctrl+Shift+Q');
    expect(shortcutLabel(['Alt', 'Digit1'])).toBe('Alt+1');
    expect(shortcutLabel(['Meta', 'Space'])).toBe('Win+Space');
    expect(shortcutLabel(['F2'])).toBe('F2');
  });

  it('compares shortcuts as sets', () => {
    expect(sameShortcut(['Control', 'KeyQ'], new Set(['KeyQ', 'Control']))).toBe(true);
    expect(sameShortcut(['Control'], ['Control', 'KeyC'])).toBe(false);
  });

  it('knows which shortcuts would fire while typing', () => {
    expect(firesWhileTyping(['KeyQ'])).toBe(true);
    expect(firesWhileTyping(['Shift', 'KeyQ'])).toBe(true);
    expect(firesWhileTyping(['Control', 'KeyQ'])).toBe(false);
    expect(firesWhileTyping(['Control', 'Shift'])).toBe(false);
  });

  it('forgets modifiers whose keyup was missed', () => {
    const held = new Set(['Control', 'Shift', 'KeyQ']);
    dropReleasedModifiers(held, { ctrlKey: false, altKey: false, shiftKey: true, metaKey: false });
    expect([...held]).toEqual(['Shift', 'KeyQ']);
  });

  it('falls back to Ctrl for a missing or broken stored value', () => {
    expect(validShortcut(undefined)).toEqual(['Control']);
    expect(validShortcut([])).toEqual(['Control']);
    expect(validShortcut([1])).toEqual(['Control']);
    expect(validShortcut(['KeyQ', 'Alt'])).toEqual(['Alt', 'KeyQ']);
  });
});
