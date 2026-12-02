import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import { SchedulePage } from '~/scheduling/schedule-page';
import { stationWatchRequested, stationWatchStopped } from '~/scheduling/scheduling-slice';
import { DEMO_STATION_ID } from '~/stream/beds';

export default function ScheduleRoute() {
	const dispatch = useDispatch();
	// The queue follows the Station while the page is open. The api refuses the stream to a token with no Station.
	useEffect(() => {
		dispatch(stationWatchRequested({ stationId: DEMO_STATION_ID }));
		return () => {
			dispatch(stationWatchStopped());
		};
	}, [dispatch]);
	return <SchedulePage />;
}
