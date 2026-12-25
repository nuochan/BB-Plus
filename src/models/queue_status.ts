export type WaitReason = 'gap' | 'rest' | 'cap' | 'rate' | 'interrupted';

export interface QueueSnapshot {
	count: number;
	pending: boolean;
	active?: 'claim' | 'mute' | 'block';
	deadline: number;
	reason?: WaitReason;
}

export function queueState(snapshot: QueueSnapshot, now: number, ready: boolean) {
	if (!snapshot.count) return 'empty';
	if (snapshot.active) return snapshot.active;
	if (!snapshot.pending) return 'review';
	if (snapshot.deadline > now) return snapshot.reason ?? 'gap';
	return ready ? 'ready' : 'session';
}

export function countdown(ms: number): string {
	const seconds = Math.max(0, Math.ceil(ms / 1000));
	const two = (n: number) => String(n).padStart(2, '0');
	const hours = Math.floor(seconds / 3600);
	return (hours ? hours + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
}
