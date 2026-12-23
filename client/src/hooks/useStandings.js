import { useState, useEffect } from 'react';
import { standingsApi } from '../api';
import { useLeague } from '../contexts/LeagueContext';
import { hasNamedTeams } from '../sports';

export function useStandings(type = '1v1', season = null, variant = null) {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const named = type === 'team' && hasNamedTeams(useLeague().sport);

  useEffect(() => {
    setData([]);   // clear stale data immediately on type/season/variant change
    setLoading(true);
    setError(null);
    const params = season ? { season } : {};
    // Pool variant filter (ignored by cornhole leagues). 'all' / null = no filter.
    if (variant && variant !== 'all') params.variant = variant;

    let stale = false;
    let fetchFn;
    if (type === 'cutthroat') fetchFn = standingsApi.cutthroat;
    else if (type === 'players') fetchFn = standingsApi.players;
    else if (type === 'team') {
      // Unnamed teams change every game, so that table is about the players.
      fetchFn = named ? standingsApi.teams : (p) => standingsApi.players({ ...p, type: 'team' });
    } else if (type === 'ffa') fetchFn = standingsApi.ffa;
    else if (type === '1v1') fetchFn = standingsApi.oneVone;
    else fetchFn = standingsApi.twoVtwo;

    fetchFn(params)
      .then((d) => { if (!stale) setData(d); })
      .catch((e) => { if (!stale) setError(e.message); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [type, season, variant, named]);

  return { data, loading, error };
}
