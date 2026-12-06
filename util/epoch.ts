/**
 * 部分实现改编自 pi-open-tui 0.3.10（MIT）；上游与许可见 third-party/README.md。
 * 会话纪元：session_start 递增。异步回调与定时器只更新自己纪元的 UI，
 * 因此会话切换后，先前发起的任务不会写入新会话的界面。
 */
export class SessionEpoch {
	private epoch = 0;

	begin(): number {
		this.epoch += 1;
		return this.epoch;
	}

	isCurrent(token: number): boolean {
		return token === this.epoch;
	}
}
