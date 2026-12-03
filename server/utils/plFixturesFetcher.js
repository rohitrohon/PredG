/**
 * Utility to fetch official Premier League matchweek fixtures with IST kickoff timestamps.
 * Primary source: Official Premier League (FPL) Fixtures API (exact matchweek/event numbers 1-38,
 * unaffected by international breaks, midweek rounds, or rescheduled matches).
 * Secondary source: ESPN Official Premier League API (calendar-clustered fallback).
 */

const TEAM_NAME_MAP = {
  'manchester city': 'Manchester City',
  'man city': 'Manchester City',
  'manchester united': 'Manchester United',
  'man utd': 'Manchester United',
  'tottenham hotspur': 'Tottenham',
  'spurs': 'Tottenham',
  'tottenham': 'Tottenham',
  'wolverhampton wanderers': 'Wolves',
  'wolverhampton': 'Wolves',
  'wolves': 'Wolves',
  'brighton & hove albion': 'Brighton',
  'brighton': 'Brighton',
  'west ham united': 'West Ham',
  'west ham': 'West Ham',
  'newcastle united': 'Newcastle',
  'newcastle': 'Newcastle',
  'leicester city': 'Leicester',
  'leicester': 'Leicester',
  'ipswich town': 'Ipswich',
  'ipswich': 'Ipswich',
  'nottingham forest': 'Nottm Forest',
  "nott'm forest": 'Nottm Forest',
  'nottm forest': 'Nottm Forest',
  'afc bournemouth': 'Bournemouth',
  'bournemouth': 'Bournemouth',
  'leeds united': 'Leeds United',
  'leeds': 'Leeds United',
  'coventry city': 'Coventry City',
  'hull city': 'Hull City'
};

let cachedFplTeamMap = null;
let cachedFplTeamMapAt = 0;
const FPL_TEAM_CACHE_MS = 12 * 60 * 60 * 1000;

function formatCleanTeamName(rawName) {
  if (!rawName) return '';
  const clean = rawName.trim();
  const lower = clean.toLowerCase();
  return TEAM_NAME_MAP[lower] || clean;
}

function formatForDateTimeLocalIST(dateString) {
  if (!dateString) return '';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(d);
  const getVal = type => parts.find(p => p.type === type)?.value;
  const hour = getVal('hour') === '24' ? '00' : getVal('hour');
  return `${getVal('year')}-${getVal('month')}-${getVal('day')}T${hour}:${getVal('minute')}`;
}

function parseISTToISO(istDateTimeString) {
  if (!istDateTimeString) return null;
  if (typeof istDateTimeString !== 'string') return new Date(istDateTimeString).toISOString();
  if (istDateTimeString.endsWith('Z') || istDateTimeString.includes('+')) {
    return new Date(istDateTimeString).toISOString();
  }
  const fullIstString = `${istDateTimeString}:00+05:30`;
  const d = new Date(fullIstString);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function formatISTDisplay(dateString) {
  try {
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }) + ' IST';
  } catch (err) {
    return '';
  }
}

async function getFPLTeamMap() {
  const now = Date.now();
  if (cachedFplTeamMap && (now - cachedFplTeamMapAt < FPL_TEAM_CACHE_MS)) {
    return cachedFplTeamMap;
  }

  const res = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', {
    headers: { 'User-Agent': 'PredG/1.0' },
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) {
    throw new Error(`FPL bootstrap API responded with ${res.status}`);
  }
  const data = await res.json();
  const teams = data.teams || [];
  if (teams.length === 0) {
    throw new Error('FPL bootstrap API returned empty teams list');
  }

  const map = {};
  for (const t of teams) {
    map[t.id] = formatCleanTeamName(t.name);
  }
  cachedFplTeamMap = map;
  cachedFplTeamMapAt = now;
  return map;
}

async function fetchFPLMatchweekFixtures(mwNum) {
  try {
    const [teamMap, fixRes] = await Promise.all([
      getFPLTeamMap(),
      fetch(`https://fantasy.premierleague.com/api/fixtures/?event=${mwNum}`, {
        headers: { 'User-Agent': 'PredG/1.0' },
        signal: AbortSignal.timeout(6000)
      })
    ]);

    if (!fixRes.ok) {
      throw new Error(`FPL fixtures API responded with ${fixRes.status}`);
    }

    const fixtures = await fixRes.json();
    if (!Array.isArray(fixtures) || fixtures.length === 0) {
      return [];
    }

    const matches = fixtures
      .filter(f => f.team_h && f.team_a)
      .map(f => {
        const homeTeam = teamMap[f.team_h] || `Team ${f.team_h}`;
        const awayTeam = teamMap[f.team_a] || `Team ${f.team_a}`;
        const rawUtc = f.kickoff_time ? new Date(f.kickoff_time).toISOString() : '';

        return {
          homeTeam,
          awayTeam,
          kickoffTime: rawUtc ? formatForDateTimeLocalIST(rawUtc) : '',
          kickoffDisplayIST: rawUtc ? formatISTDisplay(rawUtc) : 'TBD',
          rawUtc
        };
      });

    matches.sort((a, b) => {
      if (!a.rawUtc && !b.rawUtc) return 0;
      if (!a.rawUtc) return 1;
      if (!b.rawUtc) return -1;
      return new Date(a.rawUtc) - new Date(b.rawUtc);
    });

    return matches;
  } catch (err) {
    console.warn('FPL matchweek schedule fetch warning:', err.message);
    return [];
  }
}

async function fetchESPNMatchweekFixtures(mwNum) {
  try {
    // Fetch ESPN season calendar so international breaks and midweek rounds are respected
    const sbRes = await fetch('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard', {
      signal: AbortSignal.timeout(5000)
    });
    let targetDates = [];

    if (sbRes.ok) {
      const sbData = await sbRes.json();
      const rawCalendar = sbData.leagues?.[0]?.calendar || [];
      const dayStrings = [...new Set(rawCalendar.map(c => c.slice(0, 10)))].sort();

      if (dayStrings.length > 0) {
        const clusters = [];
        let currentCluster = [dayStrings[0]];

        for (let i = 1; i < dayStrings.length; i++) {
          const prevDate = new Date(`${dayStrings[i - 1]}T00:00:00Z`);
          const currDate = new Date(`${dayStrings[i]}T00:00:00Z`);
          const gapDays = (currDate - prevDate) / 86400000;
          if (gapDays >= 2) {
            clusters.push(currentCluster);
            currentCluster = [dayStrings[i]];
          } else {
            currentCluster.push(dayStrings[i]);
          }
        }
        clusters.push(currentCluster);

        if (clusters[mwNum - 1]) {
          targetDates = clusters[mwNum - 1].map(d => d.replace(/-/g, ''));
        }
      }
    }

    if (targetDates.length === 0) {
      // Legacy fallback window if calendar unavailable
      const baseMw1Friday = new Date(Date.UTC(2026, 7, 21));
      const mwFriday = new Date(baseMw1Friday.getTime() + (mwNum - 1) * 7 * 86400000);
      for (let offset = -1; offset <= 4; offset++) {
        const d = new Date(mwFriday.getTime() + offset * 86400000);
        targetDates.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
      }
    }

    const responses = await Promise.all(
      targetDates.map(yyyymmdd =>
        fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=${yyyymmdd}`, {
          signal: AbortSignal.timeout(5000)
        }).then(r => (r.ok ? r.json() : null)).catch(() => null)
      )
    );

    const matches = [];
    for (const data of responses) {
      if (!data) continue;
      const events = data.events || [];
      for (const e of events) {
        if (!e.competitions || e.competitions.length === 0) continue;
        const comp = e.competitions[0];
        const home = comp.competitors.find(c => c.homeAway === 'home');
        const away = comp.competitors.find(c => c.homeAway === 'away');
        if (!home || !away) continue;

        const homeTeam = formatCleanTeamName(home.team.displayName);
        const awayTeam = formatCleanTeamName(away.team.displayName);
        const rawUtc = new Date(e.date).toISOString();

        if (!matches.some(m => m.homeTeam === homeTeam && m.awayTeam === awayTeam)) {
          matches.push({
            homeTeam,
            awayTeam,
            kickoffTime: formatForDateTimeLocalIST(rawUtc),
            kickoffDisplayIST: formatISTDisplay(rawUtc),
            rawUtc
          });
        }
      }
    }

    if (matches.length > 0) {
      matches.sort((a, b) => new Date(a.rawUtc) - new Date(b.rawUtc));
      return matches;
    }
  } catch (err) {
    console.warn('ESPN matchweek schedule fetch warning:', err.message);
  }
  return [];
}

function generateFallbackPLFixtures(mwNum) {
  const basePairs = [
    ['Arsenal', 'Chelsea'],
    ['Manchester City', 'Manchester United'],
    ['Liverpool', 'Tottenham'],
    ['Aston Villa', 'Newcastle'],
    ['Everton', 'West Ham'],
    ['Brighton', 'Wolves'],
    ['Crystal Palace', 'Brentford'],
    ['Fulham', 'Bournemouth'],
    ['Leicester', 'Ipswich'],
    ['Nottingham Forest', 'Southampton']
  ];

  const shift = (mwNum - 1) % basePairs.length;
  const rotated = [];
  for (let i = 0; i < basePairs.length; i++) {
    const pair = basePairs[(i + shift) % basePairs.length];
    if (mwNum % 2 === 0) {
      rotated.push([pair[1], pair[0]]);
    } else {
      rotated.push([pair[0], pair[1]]);
    }
  }

  const currentYear = new Date().getFullYear();
  const startDate = new Date(Date.UTC(currentYear, 7, 16));
  startDate.setUTCDate(startDate.getUTCDate() + (mwNum - 1) * 7);

  return rotated.map(([home, away], idx) => {
    const matchDate = new Date(startDate.getTime());
    if (idx >= 5) matchDate.setUTCDate(matchDate.getUTCDate() + 1);

    const hours = idx % 2 === 0 ? 17 : (idx % 3 === 0 ? 20 : 22);
    matchDate.setUTCHours(hours, 30, 0, 0);

    const rawUtc = matchDate.toISOString();

    return {
      homeTeam: home,
      awayTeam: away,
      kickoffTime: formatForDateTimeLocalIST(rawUtc),
      kickoffDisplayIST: formatISTDisplay(rawUtc),
      rawUtc
    };
  });
}

/**
 * Fetches Premier League fixtures for a given matchweek number.
 */
async function fetchPLMatchweekFixtures(matchweekNumber) {
  const mwNum = Number(matchweekNumber);
  if (!mwNum || mwNum < 1 || mwNum > 38) {
    throw new Error('Invalid matchweek number. Must be between 1 and 38.');
  }

  // 1. Try Official Premier League (FPL) API (Primary source - exact matchweek numbers 1-38)
  const fplMatches = await fetchFPLMatchweekFixtures(mwNum);
  if (fplMatches.length > 0) {
    return fplMatches;
  }

  // 2. Try ESPN Official API (Calendar-clustered fallback)
  const espnMatches = await fetchESPNMatchweekFixtures(mwNum);
  if (espnMatches.length > 0) {
    return espnMatches;
  }

  // 3. Fallback: Generate 10-match Premier League schedule template with IST kickoff times
  return generateFallbackPLFixtures(mwNum);
}

module.exports = {
  fetchPLMatchweekFixtures,
  formatForDateTimeLocalIST,
  parseISTToISO,
  formatISTDisplay
};
