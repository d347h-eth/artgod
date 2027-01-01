const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE;
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR;

// Wallet settings show the exact input in seconds with a breakdown down
// to minutes. Browser review shows just the non-zero duration components.
export function formatDuration(totalSeconds: number, { includeTotalSeconds = false } = {}): string {
	const days = Math.floor(totalSeconds / SECONDS_PER_DAY);
	const hours = Math.floor((totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
	const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
	const seconds = totalSeconds % SECONDS_PER_MINUTE;
	const parts: string[] = [];
	if (days) parts.push(count(days, 'day'));
	if (hours || (days && includeTotalSeconds)) parts.push(count(hours, 'hour'));
	if (minutes || includeTotalSeconds) parts.push(count(minutes, 'minute'));
	if (includeTotalSeconds) return `${count(totalSeconds, 'second')} (${parts.join(', ')})`;
	if (seconds || !parts.length) parts.push(count(seconds, 'second'));
	return parts.join(' ');
}

function count(value: number, unit: 'day' | 'hour' | 'minute' | 'second'): string {
	return `${value} ${unit}${value === 1 ? '' : 's'}`;
}
