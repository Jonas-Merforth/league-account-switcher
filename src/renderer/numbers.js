// One number format for the whole page. The app is in English, so a German
// Windows must not mix 17.622 and 17,622 in one line.
export const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 });
export const oneDecimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const percentOf = (value) => value > 0 && value < 0.005 ? '<1%' : percent.format(value);

export function signedGold(diff) {
  if (diff == null) return '';
  const rounded = Math.round(diff);
  if (rounded === 0) return '0';
  return `${rounded > 0 ? '+' : '−'}${whole.format(Math.abs(rounded))}`;
}

// 9,872, 24.4k and 172k, for figures read from a distance.
export const short = (value) => value >= 100_000 ? `${Math.round(value / 1000)}k`
  : value >= 10_000 ? `${(value / 1000).toFixed(1)}k` : whole.format(value);
export const signedShort = (value) => Math.abs(value) >= 10_000
  ? `${value > 0 ? '+' : '−'}${(Math.abs(value) / 1000).toFixed(1)}k` : signedGold(value);

export const ordinal = (value) => {
  const rule = new Intl.PluralRules('en-US', { type: 'ordinal' }).select(value);
  return `${value}${{ one: 'st', two: 'nd', few: 'rd' }[rule] || 'th'}`;
};

export function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const rest = `${String(Math.floor(total / 60) % 60).padStart(hours ? 2 : 1, '0')}:${String(total % 60).padStart(2, '0')}`;
  return hours ? `${hours}:${rest}` : rest;
}
