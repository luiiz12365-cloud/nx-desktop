// KeyboardEvent.code -> [scancode (conjunto 1), estendida?]. Só o que está aqui pode ser injetado.
const T = {};
const add = (codigo, scan, ext = false) => { T[codigo] = [scan, ext]; };

'QWERTYUIOP'.split('').forEach((l, i) => add('Key' + l, [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19][i]));
'ASDFGHJKL'.split('').forEach((l, i) => add('Key' + l, 0x1E + i));
'ZXCVBNM'.split('').forEach((l, i) => add('Key' + l, 0x2C + i));
for (let i = 1; i <= 9; i++) add('Digit' + i, 0x01 + i);
add('Digit0', 0x0B);
for (let i = 1; i <= 10; i++) add('F' + i, 0x3A + i);
add('F11', 0x57); add('F12', 0x58);

[['Escape', 0x01], ['Minus', 0x0C], ['Equal', 0x0D], ['Backspace', 0x0E], ['Tab', 0x0F], ['BracketLeft', 0x1A],
 ['BracketRight', 0x1B], ['Enter', 0x1C], ['ControlLeft', 0x1D], ['Semicolon', 0x27], ['Quote', 0x28], ['Backquote', 0x29],
 ['ShiftLeft', 0x2A], ['Backslash', 0x2B], ['Comma', 0x33], ['Period', 0x34], ['Slash', 0x35], ['ShiftRight', 0x36],
 ['NumpadMultiply', 0x37], ['AltLeft', 0x38], ['Space', 0x39], ['CapsLock', 0x3A], ['NumLock', 0x45], ['ScrollLock', 0x46],
 ['Numpad7', 0x47], ['Numpad8', 0x48], ['Numpad9', 0x49], ['NumpadSubtract', 0x4A], ['Numpad4', 0x4B], ['Numpad5', 0x4C],
 ['Numpad6', 0x4D], ['NumpadAdd', 0x4E], ['Numpad1', 0x4F], ['Numpad2', 0x50], ['Numpad3', 0x51], ['Numpad0', 0x52],
 ['NumpadDecimal', 0x53], ['IntlBackslash', 0x56]].forEach(([c, s]) => add(c, s));

[['NumpadEnter', 0x1C], ['ControlRight', 0x1D], ['NumpadDivide', 0x35], ['AltRight', 0x38], ['Home', 0x47], ['ArrowUp', 0x48],
 ['PageUp', 0x49], ['ArrowLeft', 0x4B], ['ArrowRight', 0x4D], ['End', 0x4F], ['ArrowDown', 0x50], ['PageDown', 0x51],
 ['Insert', 0x52], ['Delete', 0x53], ['MetaLeft', 0x5B], ['MetaRight', 0x5C], ['ContextMenu', 0x5D]].forEach(([c, s]) => add(c, s, true));

// ABNT2: "/ ?" ao lado do Shift direito e o ponto/vírgula extra do teclado numérico
add('IntlRo', 0x73); add('NumpadComma', 0x7E);

module.exports = Object.freeze(T);
