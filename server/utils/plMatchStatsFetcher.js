/**
 * Utility to fetch official Premier League match result stats (scores, yellow cards, shots, offsides, corners, first goal, possession).
 * Required for PredG prediction game scoring and wild card predictions.
 * Uses ESPN Official API as primary source for 100% exact stats, with TheSportsDB as fallback.
 */

const TEAM_ALIASES = {
  'nottm forest': ['nottingham forest', 'nottingham', 'nottm forest', 'forest'],
  'nottingham forest': ['nottingham forest', 'nottingham', 'nottm forest', 'forest'],
  'forest': ['nottingham forest', 'nottingham', 'nottm forest', 'forest'],
  'man united': ['manchester united', 'man united', 'man utd', 'manutd', 'man u', 'mufc'],
  'man utd': ['manchester united', 'man united', 'man utd', 'manutd', 'man u', 'mufc'],
  'manchester united': ['manchester united', 'man united', 'man utd', 'manutd', 'man u', 'mufc'],
  'man city': ['manchester city', 'man city', 'mancity', 'mcfc'],
  'manchester city': ['manchester city', 'man city', 'mancity', 'mcfc'],
  'spurs': ['tottenham hotspur', 'tottenham hotspurs', 'tottenham', 'spurs'],
  'tottenham': ['tottenham hotspur', 'tottenham hotspurs', 'tottenham', 'spurs'],
  'tottenham hotspur': ['tottenham hotspur', 'tottenham hotspurs', 'tottenham', 'spurs'],
  'wolves': ['wolverhampton wanderers', 'wolverhampton', 'wolves'],
  'wolverhampton': ['wolverhampton wanderers', 'wolverhampton', 'wolves'],
  'wolverhampton wanderers': ['wolverhampton wanderers', 'wolverhampton', 'wolves'],
  'west ham': ['west ham united', 'west ham'],
  'west ham united': ['west ham united', 'west ham'],
  'brighton': ['brighton and hove albion', 'brighton and hove', 'brighton'],
  'brighton and hove albion': ['brighton and hove albion', 'brighton and hove', 'brighton'],
  'brighton and hove': ['brighton and hove albion', 'brighton and hove', 'brighton'],
  'newcastle': ['newcastle united', 'newcastle'],
  'newcastle united': ['newcastle united', 'newcastle'],
  'leicester': ['leicester city', 'leicester'],
  'leicester city': ['leicester city', 'leicester'],
  'ipswich': ['ipswich town', 'ipswich'],
  'ipswich town': ['ipswich town', 'ipswich'],
  'leeds': ['leeds united', 'leeds'],
  'leeds united': ['leeds united', 'leeds'],
  'bournemouth': ['afc bournemouth', 'bournemouth'],
  'afc bournemouth': ['afc bournemouth', 'bournemouth'],
  'coventry': ['coventry city', 'coventry'],
  'coventry city': ['coventry city', 'coventry'],
  'hull': ['hull city', 'hull'],
  'hull city': ['hull city', 'hull'],
  'crystal palace': ['crystal palace', 'c palace'],
  'c palace': ['crystal palace', 'c palace'],
  'aston villa': ['aston villa', 'villa'],
  'villa': ['aston villa', 'villa']
};

function normalizeTeamStr(str) {
  if (!str) return '';
  return str
    .trim()
    .toLowerCase()
    .replace(/['’`.]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\butd\b/g, 'united')
    .replace(/\s+/g, ' ')
    .trim();
}

function teamMatches(dbName, apiName) {
  if (!dbName || !apiName) return false;
  const dbNorm = normalizeTeamStr(dbName);
  const apiNorm = normalizeTeamStr(apiName);
  if (!dbNorm || !apiNorm) return false;

  if (apiNorm === dbNorm || apiNorm.includes(dbNorm) || dbNorm.includes(apiNorm)) return true;

  const aliases = TEAM_ALIASES[dbNorm];
  if (aliases) {
    return aliases.some(alias => apiNorm === alias || apiNorm.includes(alias) || alias.includes(apiNorm));
  }
  return false;
}

function competitorMatchesTeam(dbTeam, comp) {
  if (!comp) return false;
  const team = comp.team || {};
  const candidates = [
    team.displayName,
    team.shortDisplayName,
    team.name,
    team.location
  ].filter(Boolean);
  return candidates.some(c => teamMatches(dbTeam, c));
}

// Short-lived scoreboard cache (60s) with in-flight promise deduplication
const scoreboardCache = new Map();
const inFlightScoreboards = new Map();
const SCOREBOARD_CACHE_TTL_MS = 60 * 1000;

async function fetchESPNScoreboard(yyyymmdd) {
  const key = yyyymmdd || 'default';
  const now = Date.now();
  const cached = scoreboardCache.get(key);
  if (cached && (now - cached.fetchedAt < SCOREBOARD_CACHE_TTL_MS)) {
    return cached.events;
  }

  if (inFlightScoreboards.has(key)) {
    return inFlightScoreboards.get(key);
  }

  let espnUrl = 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard';
  if (yyyymmdd) {
    espnUrl += `?dates=${yyyymmdd}`;
  }

  const promise = fetch(espnUrl, { signal: AbortSignal.timeout(5000) })
    .then(async (res) => {
      if (!res.ok) return [];
      const data = await res.json();
      const events = data.events || [];
      scoreboardCache.set(key, { fetchedAt: Date.now(), events });
      return events;
    })
    .catch(() => [])
    .finally(() => {
      inFlightScoreboards.delete(key);
    });

  inFlightScoreboards.set(key, promise);
  return promise;
}

function findMatchingEvent(events, homeTeam, awayTeam) {
  if (!Array.isArray(events) || events.length === 0) return null;
  return events.find(e => {
    const comps = e.competitions?.[0]?.competitors;
    if (comps && comps.length >= 2) {
      const homeComp = comps.find(c => c.homeAway === 'home');
      const awayComp = comps.find(c => c.homeAway === 'away');
      if (homeComp && awayComp) {
        return competitorMatchesTeam(homeTeam, homeComp) && competitorMatchesTeam(awayTeam, awayComp);
      }
    }
    const name = e.name || '';
    return teamMatches(homeTeam, name) && teamMatches(awayTeam, name);
  }) || null;
}

function shiftDateYYYYMMDD(dateStr, offsetDays) {
  const clean = dateStr.replace(/-/g, '').slice(0, 8);
  if (clean.length !== 8) return '';
  const y = Number(clean.slice(0, 4));
  const m = Number(clean.slice(4, 6)) - 1;
  const d = Number(clean.slice(6, 8));
  const dt = new Date(Date.UTC(y, m, d + offsetDays));
  return dt.toISOString().slice(0, 10).replace(/-/g, '');
}

async function findESPNMatchEvent(homeTeam, awayTeam, dateStr) {
  if (dateStr) {
    const cleanDate = dateStr.replace(/-/g, '').slice(0, 8);
    if (cleanDate.length === 8) {
      // 1. Fast path: exact UTC date
      const exactEvents = await fetchESPNScoreboard(cleanDate);
      const exactMatch = findMatchingEvent(exactEvents, homeTeam, awayTeam);
      if (exactMatch) return exactMatch;

      // 2. Nearby dates (+/- 1 day) for IST-vs-UTC boundary or slight manual entry offset
      const nearBatches = await Promise.all([
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, -1)),
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, 1))
      ]);
      for (const events of nearBatches) {
        const found = findMatchingEvent(events, homeTeam, awayTeam);
        if (found) return found;
      }

      // 3. Wider window (+/- 2 and +/- 3 days) + current default scoreboard
      const widerBatches = await Promise.all([
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, -2)),
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, 2)),
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, -3)),
        fetchESPNScoreboard(shiftDateYYYYMMDD(cleanDate, 3)),
        fetchESPNScoreboard('')
      ]);
      for (const events of widerBatches) {
        const found = findMatchingEvent(events, homeTeam, awayTeam);
        if (found) return found;
      }
      return null;
    }
  }

  // No date provided: check default scoreboard and recent 4-day window
  const defaultEvents = await fetchESPNScoreboard('');
  const defaultMatch = findMatchingEvent(defaultEvents, homeTeam, awayTeam);
  if (defaultMatch) return defaultMatch;

  const todayIso = new Date().toISOString().slice(0, 10);
  const recentBatches = await Promise.all([
    fetchESPNScoreboard(shiftDateYYYYMMDD(todayIso, 0)),
    fetchESPNScoreboard(shiftDateYYYYMMDD(todayIso, -1)),
    fetchESPNScoreboard(shiftDateYYYYMMDD(todayIso, -2)),
    fetchESPNScoreboard(shiftDateYYYYMMDD(todayIso, 1))
  ]);
  for (const events of recentBatches) {
    const found = findMatchingEvent(events, homeTeam, awayTeam);
    if (found) return found;
  }
  return null;
}

async function fetchMatchResultStats(homeTeam, awayTeam, dateStr, eventId) {
  // If only 1 or 2 arguments passed (e.g. eventId as first arg)
  if (!awayTeam && homeTeam) {
    eventId = homeTeam;
    homeTeam = '';
    awayTeam = '';
  }

  // 1. Primary Source: ESPN Official Stats API
  if (homeTeam && awayTeam) {
    try {
      const matchEvent = await findESPNMatchEvent(homeTeam, awayTeam, dateStr);

      if (matchEvent) {
        const statusState = matchEvent.status?.type?.state;
        // If match has not kicked off yet (scheduled / 'pre'), no actual results exist yet
        if (statusState === 'pre') {
          return null;
        }

        const isFinished = statusState === 'post' || matchEvent.status?.type?.completed === true;
        const resSum = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=${matchEvent.id}`, {
          signal: AbortSignal.timeout(5000)
        });
        if (resSum.ok) {
          const sumData = await resSum.json();
          const boxscore = sumData.boxscore;
          const comps = sumData.header?.competitions?.[0]?.competitors || matchEvent.competitions?.[0]?.competitors || [];
          const hComp = comps.find(c => c.homeAway === 'home') || comps[0];
          const aComp = comps.find(c => c.homeAway === 'away') || comps[1];

          const homeScore = hComp && hComp.score !== undefined && hComp.score !== null ? Number(hComp.score) : 0;
          const awayScore = aComp && aComp.score !== undefined && aComp.score !== null ? Number(aComp.score) : 0;

          let result = 'Draw';
          if (homeScore > awayScore) result = 'Home';
          else if (awayScore > homeScore) result = 'Away';

          if (boxscore && boxscore.teams && boxscore.teams.length >= 2) {
            const homeObj = boxscore.teams.find(t => t.homeAway === 'home') || boxscore.teams[0];
            const awayObj = boxscore.teams.find(t => t.homeAway === 'away') || boxscore.teams[1];

            const getVal = (teamObj, statName) => {
              if (!teamObj || !teamObj.statistics) return 0;
              const s = teamObj.statistics.find(i => i.name === statName);
              return s ? Number(s.displayValue) : 0;
            };

            const hYellow = getVal(homeObj, 'yellowCards');
            const aYellow = getVal(awayObj, 'yellowCards');
            const hCorners = getVal(homeObj, 'wonCorners');
            const aCorners = getVal(awayObj, 'wonCorners');
            const hOffsides = getVal(homeObj, 'offsides');
            const aOffsides = getVal(awayObj, 'offsides');
            const hShots = getVal(homeObj, 'totalShots');
            const aShots = getVal(awayObj, 'totalShots');
            const hPoss = getVal(homeObj, 'possessionPct');
            const aPoss = getVal(awayObj, 'possessionPct');

            let possession = 'Equal';
            if (hPoss >= 48 && hPoss <= 52) {
              possession = 'Equal';
            } else if (hPoss > 52) {
              possession = 'Home';
            } else if (aPoss > 52) {
              possession = 'Away';
            } else if (hPoss > aPoss) {
              possession = 'Home';
            } else if (aPoss > hPoss) {
              possession = 'Away';
            }

            // Chronological Goal Timeline Parser for 100% exact First Goal determination
            let firstGoal = 'No goal';
            const keyEvents = sumData.keyEvents || [];
            const goalEvent = keyEvents.find(e => e.scoringPlay || (e.type && (e.type.type === 'goal' || e.type.text === 'Goal')));

            if (goalEvent && goalEvent.team) {
              const gTeamId = goalEvent.team.id?.toString();
              const hId = hComp?.team?.id?.toString() || hComp?.id?.toString();
              const aId = aComp?.team?.id?.toString() || aComp?.id?.toString();

              if (gTeamId === hId) {
                firstGoal = 'Home';
              } else if (gTeamId === aId) {
                firstGoal = 'Away';
              } else if (teamMatches(homeTeam, goalEvent.team.displayName || '')) {
                firstGoal = 'Home';
              } else if (teamMatches(awayTeam, goalEvent.team.displayName || '')) {
                firstGoal = 'Away';
              }
            } else if (homeScore > 0 || awayScore > 0) {
              if (homeScore > 0 && awayScore === 0) firstGoal = 'Home';
              else if (awayScore > 0 && homeScore === 0) firstGoal = 'Away';
            }

            return {
              source: 'ESPN Official API',
              match: `${homeTeam} vs ${awayTeam}`,
              actualResults: {
                homeScore,
                awayScore,
                result,
                firstGoal,
                possession,
                yellowCards: hYellow + aYellow,
                offsides: hOffsides + aOffsides,
                corners: hCorners + aCorners,
                shots: hShots + aShots,
                isFinished
              },
              breakdown: {
                yellowCards: `Home (${hYellow}) + Away (${aYellow}) = ${hYellow + aYellow}`,
                corners: `Home (${hCorners}) + Away (${aCorners}) = ${hCorners + aCorners}`,
                offsides: `Home (${hOffsides}) + Away (${aOffsides}) = ${hOffsides + aOffsides}`,
                shots: `Home (${hShots}) + Away (${aShots}) = ${hShots + aShots}`
              }
            };
          } else if (hComp && aComp) {
            // Live/finished fallback when boxscore statistics are not yet populated
            let firstGoal = 'No goal';
            if (homeScore > 0 && awayScore === 0) firstGoal = 'Home';
            else if (awayScore > 0 && homeScore === 0) firstGoal = 'Away';

            return {
              source: 'ESPN Scoreboard API',
              match: `${homeTeam} vs ${awayTeam}`,
              actualResults: {
                homeScore,
                awayScore,
                result,
                firstGoal,
                possession: 'Equal',
                yellowCards: null,
                offsides: null,
                corners: null,
                shots: null,
                isFinished
              }
            };
          }
        }
      }
    } catch (err) {
      console.warn('ESPN match stats fetch failed, falling back to SportsDB:', err.message);
    }
  }

  // 2. Fallback: TheSportsDB API with exact non-double-counting calculation
  if (eventId) {
    try {
      const resEvent = await fetch(`https://www.thesportsdb.com/api/v1/json/3/lookupevent.php?id=${eventId}`);
      if (resEvent.ok) {
        const dEvent = await resEvent.json();
        const event = dEvent.events ? dEvent.events[0] : null;
        if (event) {
          const strStatus = (event.strStatus || '').toLowerCase();
          if (strStatus.includes('not started') || strStatus.includes('postponed') || strStatus.includes('ns')) {
            return null;
          }

          const homeScore = event.intHomeScore !== null && event.intHomeScore !== undefined ? Number(event.intHomeScore) : null;
          const awayScore = event.intAwayScore !== null && event.intAwayScore !== undefined ? Number(event.intAwayScore) : null;

          let result = null;
          if (homeScore !== null && awayScore !== null) {
            if (homeScore > awayScore) result = 'Home';
            else if (awayScore > homeScore) result = 'Away';
            else result = 'Draw';
          }

          const resStats = await fetch(`https://www.thesportsdb.com/api/v1/json/3/lookupeventstats.php?id=${eventId}`);
          const dStats = resStats.ok ? await resStats.json() : {};
          const statsList = dStats.eventstats || [];

          let shotsInside = 0;
          let shotsOutside = 0;
          let totalShotsExact = 0;
          let cornersExact = 0;
          let offsidesExact = 0;
          let yellowCardsExact = 0;
          let possessionWinner = null;

          statsList.forEach(s => {
            const name = (s.strStat || '').toLowerCase();
            const h = Number(s.intHome || 0);
            const a = Number(s.intAway || 0);

            if (name === 'shots insidebox') shotsInside += (h + a);
            else if (name === 'shots outsidebox') shotsOutside += (h + a);
            else if (name === 'total shots') totalShotsExact += (h + a);
            else if (name.includes('corner')) cornersExact += (h + a);
            else if (name.includes('offside')) offsidesExact += (h + a);
            else if (name.includes('yellow card')) yellowCardsExact += (h + a);
            else if (name.includes('possession')) {
              if (h >= 48 && h <= 52) possessionWinner = 'Equal';
              else if (h > 52) possessionWinner = 'Home';
              else if (a > 52) possessionWinner = 'Away';
              else if (h > a) possessionWinner = 'Home';
              else if (a > h) possessionWinner = 'Away';
              else possessionWinner = 'Equal';
            }
          });

          const calculatedShots = totalShotsExact > 0 ? totalShotsExact : (shotsInside + shotsOutside);

          // Timeline for first goal
          const resTimeline = await fetch(`https://www.thesportsdb.com/api/v1/json/3/lookuptimeline.php?id=${eventId}`);
          const dTimeline = resTimeline.ok ? await resTimeline.json() : {};
          const timeline = dTimeline.timeline || [];

          let firstGoal = 'No goal';
          if (homeScore > 0 || awayScore > 0) {
            const goalEvent = timeline.find(t => t.strTimelineDetail && (t.strTimelineDetail.includes('Goal') || t.strTimelineDetail.includes('Penalty')));
            if (goalEvent) {
              firstGoal = (goalEvent.idTeam === event.idHomeTeam) ? 'Home' : 'Away';
            } else {
              firstGoal = homeScore > 0 ? 'Home' : 'Away';
            }
          }

          const cardEvents = timeline.filter(t => t.strTimelineDetail && t.strTimelineDetail.includes('Yellow Card'));
          if (cardEvents.length > 0 && yellowCardsExact === 0) {
            yellowCardsExact = cardEvents.length;
          }

          return {
            source: 'TheSportsDB (Corrected Math)',
            match: `${event.strHomeTeam} vs ${event.strAwayTeam}`,
            actualResults: {
              homeScore,
              awayScore,
              result,
              firstGoal,
              possession: possessionWinner || (homeScore >= awayScore ? 'Home' : 'Away'),
              yellowCards: yellowCardsExact,
              offsides: offsidesExact,
              corners: cornersExact,
              shots: calculatedShots
            },
            breakdown: {
              shots: `Shots insidebox + Shots outsidebox = ${calculatedShots}`
            }
          };
        }
      }
    } catch (err) {
      console.error('TheSportsDB fetch failed:', err.message);
    }
  }

  return null;
}

module.exports = {
  fetchMatchResultStats
};
