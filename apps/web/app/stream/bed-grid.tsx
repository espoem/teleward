import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '~/i18n';
import { BedTile } from './bed-tile';

export interface GridBed {
	streamId: string;
	number: number;
}

/** A 720p feed that was opened for hover or keyboard focus closes this long after the pointer or focus left. */
export const PRELOAD_GRACE_MS = 2000;

const ARROW_STEP = new Map<string, -1 | 1>([
	['ArrowRight', 1],
	['ArrowDown', 1],
	['ArrowLeft', -1],
	['ArrowUp', -1],
]);

interface FocusRequest {
	streamId: string;
	/** The time of the input event that asked, on the `performance.now()` clock. */
	at: number;
}

/**
 * The Station grid: every Bed's tile live at 360p, and at most one Bed in Focus. Focus is a layout change, not a
 * new view: the Bed's tile keeps its elements and its warm 360p buffer, grows to the full row, and 720p takes over
 * once it has a frame. Moving the pointer or the keyboard onto a tile preloads its 720p feed, one Bed at a time.
 *
 * Keyboard: the Focus buttons form one roving tab stop. Arrow keys, Home and End move between Beds; Enter or Space
 * puts the Bed in Focus or leaves it; Escape leaves Focus from anywhere.
 */
export function BedGrid({ beds }: { beds: readonly GridBed[] }) {
	const { t } = useLocale();
	const hintId = useId();
	const grid = useRef<HTMLDivElement>(null);
	const [focus, setFocus] = useState<FocusRequest>();
	const [preloadId, setPreloadId] = useState<string>();
	const [rovingId, setRovingId] = useState<string | undefined>(beds[0]?.streamId);
	const [announcement, setAnnouncement] = useState('');
	const releaseTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => () => clearTimeout(releaseTimer.current), []);

	const wantHd = useCallback((streamId: string) => {
		clearTimeout(releaseTimer.current);
		setPreloadId(streamId);
	}, []);
	const releaseHd = useCallback((streamId: string) => {
		clearTimeout(releaseTimer.current);
		releaseTimer.current = setTimeout(
			() => setPreloadId((current) => (current === streamId ? undefined : current)),
			PRELOAD_GRACE_MS,
		);
	}, []);

	const leaveFocus = useCallback(() => {
		setFocus(undefined);
		setAnnouncement(t.gridFocusOff);
	}, [t]);

	// Escape leaves Focus wherever the keyboard is, so a clinician never needs to find the button again.
	useEffect(() => {
		if (!focus) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented) return;
			event.preventDefault();
			leaveFocus();
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, [focus, leaveFocus]);

	const toggleFocus = (bed: GridBed, at: number) => {
		if (focus?.streamId === bed.streamId) return leaveFocus();
		setFocus({ streamId: bed.streamId, at });
		setRovingId(bed.streamId);
		setAnnouncement(t.gridFocusOn(t.bedName(bed.number)));
	};

	// Arrow keys move between the Focus buttons. Only the roving stop is in the tab order.
	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>('button[data-focus-control]') ?? [])];
		const from = buttons.indexOf(event.target as HTMLButtonElement);
		if (from < 0) return;
		const step = ARROW_STEP.get(event.key);
		const to = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : step ? from + step : undefined;
		if (to === undefined) return;
		event.preventDefault();
		buttons[Math.min(Math.max(to, 0), buttons.length - 1)]?.focus();
	};

	return (
		<div
			ref={grid}
			role="group"
			className="bed-grid"
			aria-label={t.gridLabel}
			aria-describedby={hintId}
			data-focus={focus?.streamId}
			onKeyDown={onKeyDown}
		>
			<p id={hintId} className="grid-hint">
				{t.gridHint}
			</p>
			{beds.map((bed) => {
				const bedName = t.bedName(bed.number);
				const focused = focus?.streamId === bed.streamId;
				return (
					<div
						key={bed.streamId}
						className="bed-cell"
						data-focused={focused ? '' : undefined}
						onPointerEnter={() => wantHd(bed.streamId)}
						onPointerLeave={() => releaseHd(bed.streamId)}
						onFocus={(event) => {
							if (!(event.target instanceof HTMLButtonElement)) return;
							setRovingId(bed.streamId);
							wantHd(bed.streamId);
						}}
						onBlur={() => releaseHd(bed.streamId)}
					>
						<BedTile
							streamId={bed.streamId}
							number={bed.number}
							focused={focused}
							focusedAt={focused ? focus.at : undefined}
							preload={preloadId === bed.streamId}
							focusControl={
								<button
									type="button"
									className="tile-focus"
									data-focus-control={bed.streamId}
									tabIndex={rovingId === bed.streamId ? 0 : -1}
									aria-label={focused ? t.tileLeaveFocusLabel(bedName) : t.tileFocusLabel(bedName)}
									onClick={(event) => toggleFocus(bed, event.timeStamp)}
								>
									{focused ? t.tileLeaveFocus : t.tileFocus}
								</button>
							}
						/>
					</div>
				);
			})}
			<p className="sr-only" aria-live="polite" aria-atomic="true">
				{announcement}
			</p>
		</div>
	);
}
