/** Dot-matrix display, like the ones at airport gates: 5 x 7 characters drawn as glowing dots. */

// Each glyph is seven rows of five bits
const GLYPHS = {
  A: "0E11111F111111", B: "1E11111E11111E", C: "0E11101010110E", D: "1E11111111111E", E: "1F10101E10101F", F: "1F10101E101010",
  G: "0E11101711110F", H: "1111111F111111", I: "0E04040404040E", J: "0702020202120C", K: "11121418141211", L: "1010101010101F",
  M: "111B1515111111", N: "11111915131111", O: "0E11111111110E", P: "1E11111E101010", Q: "0E11111115120D", R: "1E11111E141211",
  S: "0F10100E01011E", T: "1F040404040404", U: "1111111111110E", V: "11111111110A04", W: "1111111515150A", X: "11110A040A1111",
  Y: "1111110A040404", Z: "1F01020408101F", 0: "0E11131519110E", 1: "040C040404040E", 2: "0E11010204081F", 3: "1F02040201110E",
  4: "02060A121F0202", 5: "1F101E0101110E", 6: "0608101E11110E", 7: "1F010204080808", 8: "0E11110E11110E", 9: "0E11110F01020C",
  "-": "0000001F000000", "+": "0004041F040400", "·": "00000004000000", ".": "00000000000C0C",
};

const COLS = 90, ROWS = 47, LINE_HEIGHT = 14;

/** @param lines [[text, cssColor], ...], at most three */
export function drawMatrix(canvas, lines) {
  const g = canvas.getContext("2d");
  const s = canvas.width / COLS, r = s * 0.36;
  const lit = new Map();
  lines.forEach(([text, color], row) => {
    const t = text.toUpperCase();
    // 15 characters of 6 columns fill the display
    const chars = [...t].slice(0, Math.floor(COLS / 6));
    const x0 = Math.floor((COLS - chars.length * 6 + 1) / 2), y0 = 5 + row * LINE_HEIGHT;
    chars.forEach((ch, i) => {
      const code = GLYPHS[ch];
      if (!code) return;
      for (let y = 0; y < 7; y++) {
        const bits = Number.parseInt(code.slice(y * 2, y * 2 + 2), 16);
        for (let x = 0; x < 5; x++) if (bits & (16 >> x)) lit.set((y0 + y) * COLS + x0 + i * 6 + x, color);
      }
    });
  });
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#1f2a35";
  g.fillRect(0, 0, canvas.width, canvas.height);
  const dots = (test) => {
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const color = lit.get(y * COLS + x);
        if (Boolean(color) !== test) continue;
        g.fillStyle = color || "#2c3945";
        g.beginPath();
        g.arc((x + 0.5) * s, (y + 0.5) * s, color ? r * 1.2 : r * 0.8, 0, Math.PI * 2);
        g.fill();
      }
    }
  };
  dots(false);
  g.shadowBlur = 6;
  for (const color of new Set(lit.values())) g.shadowColor = color;
  dots(true);
  g.shadowBlur = 0;
}
