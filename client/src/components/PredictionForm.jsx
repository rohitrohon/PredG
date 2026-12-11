import React, { useEffect, useState } from 'react';
import api from '../api';
import { Calendar, Lock, Unlock, AlertCircle, UserCheck, RotateCcw, Info, BookOpen } from 'lucide-react';

function normalizeWildCat(cat) {
  return cat && cat !== '' ? cat : 'None';
}

function haveMatchValuesChanged(origPred, currPred) {
  if (!origPred || !currPred) return false;
  const origHome = Math.abs(Number(origPred.homeScore) || 0);
  const origAway = Math.abs(Number(origPred.awayScore) || 0);
  const currHome = Math.abs(Number(currPred.homeScore) || 0);
  const currAway = Math.abs(Number(currPred.awayScore) || 0);
  const origWildCat = normalizeWildCat(origPred.wildPredictionCategory);
  const currWildCat = normalizeWildCat(currPred.wildPredictionCategory);
  const origWildVal = origWildCat === 'None' ? 0 : Math.abs(Number(origPred.wildPredictionValue) || 0);
  const currWildVal = currWildCat === 'None' ? 0 : Math.abs(Number(currPred.wildPredictionValue) || 0);

  return (
    origPred.result !== currPred.result ||
    origHome !== currHome ||
    origAway !== currAway ||
    origPred.safeBet !== currPred.safeBet ||
    origPred.firstGoal !== currPred.firstGoal ||
    origPred.possession !== currPred.possession ||
    origWildCat !== currWildCat ||
    origWildVal !== currWildVal
  );
}

function calculatePenaltyForEditedCount(count) {
  if (!count || count <= 0) return 0;
  return 50 + (count - 1) * 25;
}

function getMainDeadlineDate(matchweek) {
  if (!matchweek) return new Date();
  const kickoffTimes = (matchweek.matches || [])
    .map(m => (m.kickoffTime ? new Date(m.kickoffTime) : null))
    .filter(d => d && !isNaN(d.getTime()));

  const earliestKickoff = kickoffTimes.length > 0
    ? new Date(Math.min(...kickoffTimes.map(d => d.getTime())))
    : null;
  const adminDeadline = matchweek.deadline ? new Date(matchweek.deadline) : null;

  if (earliestKickoff && adminDeadline) {
    return earliestKickoff < adminDeadline ? earliestKickoff : adminDeadline;
  }
  return earliestKickoff || adminDeadline || new Date();
}

function PredictionForm({ user, groupId, standing, onPointsUpdate }) {
  const [matchweek, setMatchweek] = useState(null);
  const [prediction, setPrediction] = useState(null);
  const [savedPrediction, setSavedPrediction] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [deadline1Passed, setDeadline1Passed] = useState(false);
  const [allMatchesKickedOff, setAllMatchesKickedOff] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [userStandingState, setUserStandingState] = useState(standing || null);
  const [openBombDropdownMatchId, setOpenBombDropdownMatchId] = useState(null);

  // Total players count in group to compute Top/Bottom 50%
  const [totalPlayers, setTotalPlayers] = useState(8);

  // Countdown timer string
  const [countdown, setCountdown] = useState('');

  useEffect(() => {
    fetchActiveData();
  }, [groupId]);

  useEffect(() => {
    if (standing) {
      setUserStandingState(standing);
    }
  }, [standing]);

  useEffect(() => {
    if (!matchweek) return;

    const checkDeadlines = () => {
      const d1Time = getMainDeadlineDate(matchweek);
      const now = new Date();
      const d1Passed = now > d1Time;
      const allKicked = Boolean(
        matchweek.matches &&
        matchweek.matches.length > 0 &&
        matchweek.matches.every(m => m.kickoffTime && now >= new Date(m.kickoffTime))
      );

      setDeadline1Passed(d1Passed);
      setAllMatchesKickedOff(allKicked);

      if (allKicked) {
        setCountdown('LOCKED (All Matches Kicked Off)');
      } else if (d1Passed) {
        setCountdown('Main Deadline Passed — Penalty Edits Open Before Kickoff');
      } else {
        const diff = d1Time - now;
        const hrs = Math.floor(diff / (1000 * 60 * 60));
        const mins = Math.floor((diff / (1000 * 60)) % 60);
        const secs = Math.floor((diff / 1000) % 60);
        setCountdown(`Main Deadline (1st Kickoff): ${hrs}h ${mins}m ${secs}s remaining`);
      }
    };

    checkDeadlines();
    const interval = setInterval(checkDeadlines, 1000);
    return () => clearInterval(interval);
  }, [matchweek]);

  const fetchActiveData = async () => {
    try {
      setLoading(true);
      setError('');

      const mw = await api.getActiveMatchweek(groupId);
      setMatchweek(mw);

      if (mw) {
        const pred = await api.getMyPredictions(mw._id, groupId);
        setPrediction(pred);
        setSavedPrediction(JSON.parse(JSON.stringify(pred)));
      }

      // Fetch standings to count group players & extract current user standing
      const data = await api.getGroupStandings(groupId);
      const activeStandings = data.filter(
        (s) => s.userId && (s.userId._id ? s.userId._id.toString() : s.userId.toString()) !== '600000000000000000000000'
      );
      setTotalPlayers(activeStandings.length || 8);

      const myUserIdStr = (user?.id || user?._id || '').toString();
      const myStanding = data.find((s) => {
        if (!s.userId) return false;
        const uId = (s.userId._id ? s.userId._id : s.userId).toString();
        return uId === myUserIdStr;
      });
      if (myStanding) {
        setUserStandingState(myStanding);
      }
    } catch (err) {
      setError(err.message || 'Failed to load prediction form data.');
    } finally {
      setLoading(false);
    }
  };

  const calculatePowerUpCost = (powerUps) => {
    let cost = 0;
    (powerUps || []).forEach((pu) => {
      if (pu.type === 'Double') cost += 5;
      if (pu.type === 'Triple') cost += 10;
      if (pu.type === 'Shield') cost += 15;
      if (pu.type === 'Bomb') cost += 1;
    });
    return cost;
  };

  const isFullyLocked = allMatchesKickedOff;
  const isLocked = isFullyLocked;

  const checkIfMatchLocked = (matchId) => {
    if (!matchweek || !matchweek.matches || !matchId) return true;
    if (!deadline1Passed) return false;
    const match = matchweek.matches.find(m => m._id.toString() === matchId.toString());
    if (!match || !match.kickoffTime) return true;
    return new Date() >= new Date(match.kickoffTime);
  };

  const savedCaptainIdStr = savedPrediction?.captainMatchId ? savedPrediction.captainMatchId.toString() : '';
  const isCaptainLockedPostDeadline = deadline1Passed && (!savedCaptainIdStr || checkIfMatchLocked(savedCaptainIdStr));

  const isGambleActiveInSaved = Boolean(savedPrediction?.gamble?.active);
  const savedGambleMatchIdStr = savedPrediction?.gamble?.matchId ? savedPrediction.gamble.matchId.toString() : '';
  const isGambleLockedPostDeadline = deadline1Passed && (!isGambleActiveInSaved || !savedGambleMatchIdStr || checkIfMatchLocked(savedGambleMatchIdStr));

  const getMatchPowerUpKeys = (puList, matchIdStr) => {
    return (puList || [])
      .filter(pu => pu.matchId && pu.matchId.toString() === matchIdStr)
      .map(pu => `${pu.type}|${pu.type === 'Bomb' ? (pu.category || '') : ''}`)
      .sort();
  };

  const getMovablePowerUps = (type = null, category = null, excludeMatchId = null) => {
    if (!prediction?.marketPowerUps) return [];
    return prediction.marketPowerUps.filter((pu) => {
      const mIdStr = pu.matchId ? pu.matchId.toString() : '';
      if (!mIdStr || checkIfMatchLocked(mIdStr)) return false;
      if (excludeMatchId && mIdStr === excludeMatchId.toString()) return false;
      if (type && pu.type !== type) return false;
      if (type === 'Bomb' && category !== null && (pu.category || '') !== category) return false;
      return true;
    });
  };

  // Compute post-deadline edit tracking against last saved predictions (including Captain, Gamble, Power-Up shifts)
  const postDeadlineSummary = (() => {
    if (!deadline1Passed || !prediction?.predictions || !savedPrediction?.predictions || !matchweek?.matches) {
      return {
        alreadyEditedCount: 0,
        newlyChangedMatchIds: new Set(),
        projectedEditedCount: 0,
        existingPenalty: 0,
        projectedPenalty: 0
      };
    }

    const newlyChangedMatchIds = new Set();

    // 1. Captain shift
    const currCapStr = prediction.captainMatchId ? prediction.captainMatchId.toString() : '';
    if (savedCaptainIdStr && currCapStr && savedCaptainIdStr !== currCapStr) {
      newlyChangedMatchIds.add(savedCaptainIdStr);
      newlyChangedMatchIds.add(currCapStr);
    }

    // 2. Gamble shift
    const currGambleMatchStr = prediction.gamble?.active && prediction.gamble?.matchId ? prediction.gamble.matchId.toString() : '';
    if (isGambleActiveInSaved && savedGambleMatchIdStr && currGambleMatchStr && savedGambleMatchIdStr !== currGambleMatchStr) {
      newlyChangedMatchIds.add(savedGambleMatchIdStr);
      newlyChangedMatchIds.add(currGambleMatchStr);
    }

    // 3. Power-Up shifts & 4. Prediction value changes per match
    let alreadyEditedCount = 0;
    let projectedEditedCount = 0;

    prediction.predictions.forEach((currPred, idx) => {
      const mIdStr = currPred.matchId ? currPred.matchId.toString() : '';
      const origPred = savedPrediction.predictions.find(p => p.matchId && p.matchId.toString() === mIdStr) || savedPrediction.predictions[idx];
      const wasEdited = Boolean(origPred?.isPostDeadlineEdited);
      const valuesChanged = haveMatchValuesChanged(origPred, currPred);
      const origPUs = getMatchPowerUpKeys(savedPrediction.marketPowerUps, mIdStr);
      const currPUs = getMatchPowerUpKeys(prediction.marketPowerUps, mIdStr);
      const powerUpsChanged = JSON.stringify(origPUs) !== JSON.stringify(currPUs);

      if (valuesChanged || powerUpsChanged) {
        newlyChangedMatchIds.add(mIdStr);
      }
      if (wasEdited) alreadyEditedCount++;
      if (wasEdited || valuesChanged || powerUpsChanged || newlyChangedMatchIds.has(mIdStr)) {
        projectedEditedCount++;
      }
    });

    return {
      alreadyEditedCount,
      newlyChangedMatchIds,
      projectedEditedCount,
      existingPenalty: calculatePenaltyForEditedCount(alreadyEditedCount),
      projectedPenalty: calculatePenaltyForEditedCount(projectedEditedCount)
    };
  })();

  const handleResetPredictions = () => {
    if (deadline1Passed || isFullyLocked || !matchweek) return;

    if (!window.confirm('Are you sure you want to reset all your prediction entries for this matchweek back to default?')) {
      return;
    }

    const resetTemplate = matchweek.matches.map((m) => ({
      matchId: m._id,
      result: 'Home',
      homeScore: '',
      awayScore: '',
      safeBet: 'Home',
      firstGoal: 'Home',
      possession: 'Home',
      wildPredictionCategory: 'None',
      wildPredictionValue: ''
    }));

    setPrediction({
      ...prediction,
      predictions: resetTemplate,
      captainMatchId: matchweek.matches[0] ? matchweek.matches[0]._id : null,
      gamble: { active: false, points: '', matchId: null },
      marketPowerUps: []
    });

    setSuccessMsg('Prediction form reset to default template. Click Submit to save changes.');
    setError('');
  };

  const handlePredictionChange = (matchId, field, value) => {
    if (checkIfMatchLocked(matchId)) return;

    if (field === 'wildPredictionCategory' && value && value !== 'None') {
      const existingCount = prediction.predictions.filter(
        (p) => p.matchId.toString() !== matchId.toString() && p.wildPredictionCategory === value
      ).length;

      if (existingCount >= 2) {
        alert(`Rule Limit: You can select "${value}" as the wild category for a maximum of 2 matches per matchweek.`);
        return;
      }
    }

    const updatedPreds = prediction.predictions.map((p) => {
      if (p.matchId.toString() === matchId.toString()) {
        return { ...p, [field]: value };
      }
      return p;
    });

    setPrediction({ ...prediction, predictions: updatedPreds });
  };

  const getMaxGambleLimit = () => {
    const effectiveStanding = userStandingState || standing;
    const pointsVal = effectiveStanding ? effectiveStanding.totalPoints : 0;
    const rankVal = effectiveStanding ? effectiveStanding.rank : null;
    let maxG = Math.floor(pointsVal * 0.10);
    if (maxG < 0) maxG = 0;

    const half = Math.ceil((totalPlayers || 8) / 2);
    if (rankVal !== null && rankVal <= half) {
      maxG = Math.min(maxG, 500);
    } else {
      maxG = Math.min(maxG, 1000);
    }
    return maxG;
  };

  const shiftPowerUpToMatch = (fromMatchIdStr, type, category, toMatchIdStr) => {
    if (!deadline1Passed || !fromMatchIdStr || !toMatchIdStr || fromMatchIdStr === toMatchIdStr) return;
    if (checkIfMatchLocked(fromMatchIdStr) || checkIfMatchLocked(toMatchIdStr)) return;

    const currentPUs = [...(prediction.marketPowerUps || [])];
    const alreadyOnTarget = currentPUs.some(pu =>
      pu.matchId?.toString() === toMatchIdStr &&
      pu.type === type &&
      (type !== 'Bomb' || (pu.category || '') === (category || ''))
    );
    if (alreadyOnTarget) {
      alert(`Target match already has "${type}${type === 'Bomb' ? ` (${category})` : ''}".`);
      return;
    }

    const idx = currentPUs.findIndex(pu =>
      pu.matchId?.toString() === fromMatchIdStr &&
      pu.type === type &&
      (type !== 'Bomb' || (pu.category || '') === (category || ''))
    );
    if (idx === -1) return;

    currentPUs[idx] = { ...currentPUs[idx], matchId: toMatchIdStr };
    setPrediction({ ...prediction, marketPowerUps: currentPUs });
  };

  const countPowerUpsOfTypeCat = (puList, type, category = null) => {
    return (puList || []).filter(
      pu => pu.type === type && (type !== 'Bomb' || (pu.category || '') === (category || ''))
    ).length;
  };

  const togglePowerUp = (matchId, type) => {
    if (checkIfMatchLocked(matchId)) return;

    let currentPUs = [...(prediction.marketPowerUps || [])];
    const matchIdStr = matchId.toString();

    const existingIndex = currentPUs.findIndex(
      (pu) => pu.matchId.toString() === matchIdStr && pu.type === type
    );

    if (existingIndex >= 0) {
      if (deadline1Passed) {
        const savedCount = countPowerUpsOfTypeCat(savedPrediction?.marketPowerUps, type);
        const currCount = countPowerUpsOfTypeCat(currentPUs, type);
        if (currCount - 1 < savedCount) {
          alert(`Already activated "${type}" cannot be deactivated after the Main Deadline. Use the "Shift Movable Power-Ups" selector above to move it to another upcoming match.`);
          return;
        }
      }
      currentPUs.splice(existingIndex, 1);
    } else {
      const newPUs = [...currentPUs, { matchId: matchIdStr, type }];
      const savedCost = deadline1Passed ? calculatePowerUpCost(savedPrediction?.marketPowerUps || []) : 0;
      const newCost = calculatePowerUpCost(newPUs);
      const netRequiredBP = newCost - savedCost;
      const effectiveStanding = userStandingState || standing;
      const userBP = effectiveStanding?.battlePoints || 0;

      if (netRequiredBP > userBP) {
        const chipCost = type === 'Double' ? 5 : (type === 'Triple' ? 10 : 15);
        const shiftHint = deadline1Passed && getMovablePowerUps(type, null, matchIdStr).length > 0
          ? '\n\nTip: You can shift your existing active one from another upcoming match at 0 BP cost using the Shift selector above.'
          : '';
        alert(`Insufficient Battle Points!\n\nActivating a new "${type}" requires ${chipCost} BP (Net cost: ${netRequiredBP} BP), but you only have ${userBP} Battle Points available.${shiftHint}`);
        return;
      }
      currentPUs = newPUs;
    }

    setPrediction({ ...prediction, marketPowerUps: currentPUs });
  };

  const toggleBombCategory = (matchId, category) => {
    if (checkIfMatchLocked(matchId)) return;

    let currentPUs = [...(prediction.marketPowerUps || [])];
    const matchIdStr = matchId.toString();

    const existingIndex = currentPUs.findIndex(
      (pu) => pu.matchId.toString() === matchIdStr && pu.type === 'Bomb' && pu.category === category
    );

    if (existingIndex >= 0) {
      if (deadline1Passed) {
        const savedCount = countPowerUpsOfTypeCat(savedPrediction?.marketPowerUps, 'Bomb', category);
        const currCount = countPowerUpsOfTypeCat(currentPUs, 'Bomb', category);
        if (currCount - 1 < savedCount) {
          alert(`Already activated Bomb (${category}) cannot be deactivated after the Main Deadline. Use the "Shift Movable Power-Ups" selector above to move it to another upcoming match.`);
          return;
        }
      }
      currentPUs.splice(existingIndex, 1);
    } else {
      const newPUs = [...currentPUs, { matchId: matchIdStr, type: 'Bomb', category }];
      const savedCost = deadline1Passed ? calculatePowerUpCost(savedPrediction?.marketPowerUps || []) : 0;
      const newCost = calculatePowerUpCost(newPUs);
      const netRequiredBP = newCost - savedCost;
      const effectiveStanding = userStandingState || standing;
      const userBP = (effectiveStanding && effectiveStanding.battlePoints !== undefined && effectiveStanding.battlePoints !== null)
        ? effectiveStanding.battlePoints
        : 0;

      if (netRequiredBP > userBP) {
        const shiftHint = deadline1Passed && getMovablePowerUps('Bomb', category, matchIdStr).length > 0
          ? `\n\nTip: You can shift your existing Bomb (${category}) from another upcoming match at 0 BP cost using the Shift selector above.`
          : '';
        alert(`Insufficient Battle Points!\n\nActivating a new Bomb for "${category}" requires 1 BP (Net cost: ${netRequiredBP} BP), but you only have ${userBP} Battle Points available.${shiftHint}`);
        return;
      }
      currentPUs = newPUs;
    }

    setPrediction({ ...prediction, marketPowerUps: currentPUs });
  };

  const toggleGamble = (matchId) => {
    if (checkIfMatchLocked(matchId)) return;

    const matchIdStr = matchId.toString();
    const isCurrentGamble = prediction.gamble?.active && prediction.gamble?.matchId?.toString() === matchIdStr;

    if (deadline1Passed) {
      if (isGambleLockedPostDeadline) return;
      if (isCurrentGamble) {
        alert('Gamble cannot be deactivated after the Main Deadline. Click Gamble on another upcoming match to shift it there.');
        return;
      }
      setPrediction({
        ...prediction,
        gamble: {
          active: true,
          points: savedPrediction?.gamble?.points || prediction.gamble?.points || 0,
          matchId: matchIdStr
        }
      });
      return;
    }

    if (isCurrentGamble) {
      // Toggle off
      setPrediction({
        ...prediction,
        gamble: { active: false, points: '', matchId: null }
      });
    } else {
      const maxG = getMaxGambleLimit();
      if (maxG <= 0) {
        alert(`Gamble Cap Limit Reached!\n\nYour maximum allowed gamble cap is currently 0 points based on your standing balance.\n\nGamble selection has been reset.`);
        setPrediction({
          ...prediction,
          gamble: { active: false, points: '', matchId: null }
        });
        return;
      }

      // Toggle on for this match
      setPrediction({
        ...prediction,
        gamble: { active: true, points: '', matchId: matchIdStr }
      });
    }
  };

  const handleGamblePointsInputChange = (e) => {
    if (deadline1Passed || isFullyLocked) return;
    if (prediction?.gamble?.matchId && checkIfMatchLocked(prediction.gamble.matchId)) return;
    const raw = e.target.value;
    if (raw === '' || raw === null || raw === undefined) {
      setPrediction({
        ...prediction,
        gamble: { ...prediction.gamble, points: '' }
      });
      return;
    }

    const clean = String(raw).replace(/^0+(?=\d)/, '');
    if (clean === '') {
      setPrediction({
        ...prediction,
        gamble: { ...prediction.gamble, points: '' }
      });
      return;
    }

    let points = parseInt(clean, 10);
    if (isNaN(points)) {
      setPrediction({
        ...prediction,
        gamble: { ...prediction.gamble, points: '' }
      });
      return;
    }

    points = Math.abs(points);
    const maxG = getMaxGambleLimit();

    if (points > maxG) {
      alert(`Gamble Points Exceed Cap!\n\nYou entered ${points} points, which exceeds your maximum allowed gamble cap of ${maxG} points.\n\nGamble choice has been reset.`);
      setPrediction({
        ...prediction,
        gamble: { active: false, points: '', matchId: null }
      });
      return;
    }

    setPrediction({
      ...prediction,
      gamble: { ...prediction.gamble, points }
    });
  };

  const handleSubmitPredictions = async () => {
    if (isFullyLocked) return;

    if (deadline1Passed) {
      if (postDeadlineSummary.newlyChangedMatchIds.size === 0) {
        setError('No changes detected for any upcoming match.');
        return;
      }
      const additionalPenalty = postDeadlineSummary.projectedPenalty - postDeadlineSummary.existingPenalty;
      const confirmMsg = `Main Deadline has passed.\n\nYou are changing ${postDeadlineSummary.newlyChangedMatchIds.size} upcoming match(es), bringing your total post-deadline edited matches to ${postDeadlineSummary.projectedEditedCount}.\n\nTotal Penalty: -${postDeadlineSummary.projectedPenalty} pts${additionalPenalty > 0 ? ` (+${additionalPenalty} pts additional deduction)` : ''}, applied AFTER multipliers.\n\nProceed with saving these changes?`;
      if (!window.confirm(confirmMsg)) {
        return;
      }
    }

    // Validate Wild Category max-2 limit
    const catCounts = {};
    for (const p of prediction.predictions) {
      const cat = p.wildPredictionCategory;
      if (cat && cat !== 'None') {
        catCounts[cat] = (catCounts[cat] || 0) + 1;
        if (catCounts[cat] > 2) {
          setError(`Validation error: "${cat}" wild category can be selected for at most 2 matches per matchweek.`);
          return;
        }
      }
    }

    // Ensure non-negative numbers via Math.abs, defaulting blank inputs to 0
    const sanitizedPredictions = prediction.predictions.map((p) => ({
      ...p,
      homeScore: Math.abs(Number(p.homeScore) || 0),
      awayScore: Math.abs(Number(p.awayScore) || 0),
      wildPredictionValue: Math.abs(Number(p.wildPredictionValue) || 0)
    }));

    let sanitizedGamble = prediction.gamble;
    if (sanitizedGamble && sanitizedGamble.active) {
      sanitizedGamble = {
        ...sanitizedGamble,
        points: Math.abs(Number(sanitizedGamble.points) || 0)
      };
    }

    const wasAlreadySubmitted = prediction && prediction.isSubmitted;

    setSubmitting(true);
    setError('');
    setSuccessMsg('');

    try {
      const res = await api.submitPredictions(matchweek._id, {
        groupId,
        predictions: sanitizedPredictions,
        captainMatchId: prediction.captainMatchId,
        gamble: sanitizedGamble,
        marketPowerUps: prediction.marketPowerUps
      });
      setPrediction(res.prediction);
      setSavedPrediction(JSON.parse(JSON.stringify(res.prediction)));

      const successMessage = res.message || (wasAlreadySubmitted
        ? 'Predictions updated successfully!'
        : 'Predictions submitted successfully!');

      setSuccessMsg(successMessage);

      if (onPointsUpdate) {
        onPointsUpdate();
      }

      // Instant pop-up message for mobile & desktop user feedback
      alert(successMessage);
    } catch (err) {
      setError(err.message || 'Failed to submit predictions.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCleanNumericChange = (matchId, field, rawValue) => {
    if (rawValue === '' || rawValue === null || rawValue === undefined) {
      handlePredictionChange(matchId, field, '');
      return;
    }
    const cleanStr = String(rawValue).replace(/^0+(?=\d)/, '');
    if (cleanStr === '') {
      handlePredictionChange(matchId, field, '');
      return;
    }
    let parsed = parseInt(cleanStr, 10);
    if (isNaN(parsed)) parsed = '';
    else parsed = Math.abs(parsed); // Enforce non-negative absolute value
    handlePredictionChange(matchId, field, parsed);
  };

  if (loading) {
    return <div className="card" style={{ textAlign: 'center' }}>Loading prediction form...</div>;
  }

  if (error && !matchweek) {
    return <div className="card" style={{ color: 'var(--danger)', textAlign: 'center' }}>{error}</div>;
  }

  if (!matchweek) {
    return <div className="card" style={{ textAlign: 'center' }}>No active matchweeks currently scheduled.</div>;
  }



  const powerUpCost = prediction ? calculatePowerUpCost(prediction.marketPowerUps) : 0;

  // Find max gamble limit scoped to group standing points
  const effectiveStanding = userStandingState || standing;
  const userBP = (effectiveStanding && effectiveStanding.battlePoints !== undefined && effectiveStanding.battlePoints !== null)
    ? effectiveStanding.battlePoints
    : 0;
  const pointsVal = effectiveStanding ? effectiveStanding.totalPoints : 0;
  const rankVal = effectiveStanding ? effectiveStanding.rank : null;
  let maxGamble = Math.floor(pointsVal * 0.10);
  if (maxGamble < 0) maxGamble = 0;

  const half = Math.ceil(totalPlayers / 2);
  if (rankVal !== null && rankVal <= half) {
    maxGamble = Math.min(maxGamble, 500);
  } else {
    maxGamble = Math.min(maxGamble, 1000);
  }

  return (
    <div style={{ paddingBottom: '3rem' }}>
      {/* Top Header Card */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ borderBottom: 'none', marginBottom: '0.25rem', paddingBottom: 0 }}>
            Matchweek <span className="text-gradient">#{matchweek.matchweekNumber}</span> Predictions
          </h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            Main Deadline (1st Kickoff): {getMainDeadlineDate(matchweek).toLocaleString()}
          </p>
        </div>

        {/* Countdown Badge, Reset Button & Rules Info Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <button
            className="btn btn-secondary"
            style={{ padding: '0.5rem 0.85rem', fontSize: '0.8rem', gap: '0.35rem', borderColor: 'var(--primary-glow)', color: 'var(--primary)' }}
            onClick={() => setShowRulesModal(true)}
            title="View Rules & Scoring System"
          >
            <Info size={15} /> Rules
          </button>

          <button
            className="btn btn-secondary"
            style={{ padding: '0.5rem 0.85rem', fontSize: '0.8rem', gap: '0.35rem' }}
            onClick={handleResetPredictions}
            disabled={isLocked || deadline1Passed || submitting}
            title="Reset form back to default template"
          >
            <RotateCcw size={14} /> Reset Predictions
          </button>

          <div className="card" style={{ padding: '0.5rem 1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'rgba(0,0,0,0.3)', margin: 0 }}>
            {isLocked ? <Lock size={16} style={{ color: 'var(--danger)' }} /> : <Unlock size={16} style={{ color: 'var(--warning)' }} />}
            <span style={{ fontWeight: 700, fontSize: '0.85rem', color: isLocked ? 'var(--danger)' : 'var(--warning)' }}>
              {countdown}
            </span>
          </div>
        </div>
      </div>

      {/* Gamble Points Limit & Battle Points Strip (Under Nav/Header Bar) */}
      <div className="card" style={{
        marginBottom: '1.5rem',
        padding: '0.85rem 1.25rem',
        background: 'rgba(15, 23, 42, 0.8)',
        border: '1px solid var(--border-glow)',
        borderRadius: '12px',
        display: 'flex',
        justify: 'space-around',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '1rem'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem', fontWeight: 600 }}>Gamble Points Limit:</span>
          <span style={{ color: 'var(--danger)', fontWeight: 800, fontSize: '1.15rem' }}>
            {maxGamble} pts
          </span>
        </div>

        <div style={{ borderLeft: '1px solid var(--border-color)', height: '24px' }}></div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem', fontWeight: 600 }}>Battle Points Available:</span>
          <span style={{ color: 'var(--accent)', fontWeight: 800, fontSize: '1.15rem' }}>
            {userBP} BP
          </span>
          {powerUpCost > 0 && (
            <span style={{ fontSize: '0.8rem', color: 'var(--warning)', marginLeft: '0.25rem' }}>
              ({powerUpCost} BP spent)
            </span>
          )}
        </div>
      </div>

      {/* RULES MODAL OVERLAY */}
      {showRulesModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.82)',
          backdropFilter: 'blur(10px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '1rem'
        }}>
          <div className="card" style={{
            width: '100%',
            maxWidth: '680px',
            maxHeight: '88vh',
            overflowY: 'auto',
            background: 'rgba(15, 23, 42, 0.96)',
            border: '1px solid var(--primary-glow)',
            borderRadius: '16px',
            padding: '1.75rem',
            boxShadow: '0 20px 50px rgba(0,0,0,0.7)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--primary)', fontSize: '1.25rem' }}>
                <BookOpen size={22} /> PredG Point System & Rulebook
              </h3>
              <button
                className="btn btn-secondary"
                style={{ padding: '0.3rem 0.7rem', fontSize: '0.85rem', borderRadius: '50%' }}
                onClick={() => setShowRulesModal(false)}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', fontSize: '0.9rem', color: 'var(--text-main)' }}>

              {/* Match Result, First Goal & Possession Scoring */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--primary)' }}>
                <h4 style={{ color: 'var(--primary)', marginBottom: '0.5rem', fontSize: '1rem' }}>⚽ Match Result, First Goal & Possession Points</h4>
                <p style={{ marginBottom: '0.5rem', fontSize: '0.85rem' }}>Points awarded when your prediction for <strong>Match Result, First Goal, or Greater Possession</strong> is correct:</p>
                <ul style={{ paddingLeft: '1.2rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  <li><strong>Unique Prediction:</strong> <span style={{ color: 'var(--success)', fontWeight: 700 }}>100 pts</span> (Only you picked this outcome)</li>
                  <li><strong>Minority Group:</strong> <span style={{ color: 'var(--primary)', fontWeight: 700 }}>50 pts</span> (&lt; 50% of group players picked it)</li>
                  <li><strong>Majority Group:</strong> <span style={{ color: 'var(--warning)', fontWeight: 700 }}>20 pts</span> (&ge; 50% of group players picked it)</li>
                  <li><strong>Consensus (100%):</strong> <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>10 pts</span> (Everyone in group made the same pick)</li>
                  <li><strong>Incorrect Pick:</strong> <span style={{ color: 'var(--danger)', fontWeight: 700 }}>0 pts</span></li>
                </ul>
              </div>

              {/* Scoreline Scoring */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--primary)' }}>
                <h4 style={{ color: 'var(--primary)', marginBottom: '0.5rem', fontSize: '1rem' }}>📊 Scoreline Points</h4>
                <p style={{ marginBottom: '0.5rem', fontSize: '0.85rem', color: 'var(--primary-glow)' }}>
                  <strong>Safe Bet:</strong> Pick the team whose goal score you are confident in the scoreline
                </p>
                <ul style={{ paddingLeft: '1.2rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <li><strong>Exact Scoreline Match:</strong> <span style={{ color: 'var(--success)', fontWeight: 700 }}>100 pts</span></li>
                  <li><strong>Safe Bet Team Score Tally Match:</strong> <span style={{ color: 'var(--primary)', fontWeight: 700 }}>50 pts</span></li>
                  <li><em>If exact scoreline & safe bet are incorrect:</em></li>
                  <ul style={{ paddingLeft: '1rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                    <li>Away Goal Correct: <span style={{ color: 'var(--warning)', fontWeight: 700 }}>20 pts</span></li>
                    <li>Home Goal Correct: <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>10 pts</span></li>
                    <li>Both Goals Incorrect: <span style={{ color: 'var(--danger)', fontWeight: 700 }}>0 pts</span></li>
                  </ul>
                </ul>
              </div>

              {/* Wild Category */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--success)' }}>
                <h4 style={{ color: 'var(--success)', marginBottom: '0.5rem', fontSize: '1rem' }}>🎯 Wild Category</h4>
                <p>Predict exact stats for <em>Yellow Cards, Offsides, Corners, or Total Shots</em>:</p>
                <ul style={{ paddingLeft: '1.2rem', marginTop: '0.3rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <li><strong>Correct Exact Count:</strong> <span style={{ color: 'var(--success)', fontWeight: 700 }}>100 pts</span></li>
                  <li><strong>Incorrect Count:</strong> <span style={{ color: 'var(--danger)', fontWeight: 700 }}>0 pts</span></li>
                </ul>
                <p style={{ marginTop: '0.4rem', fontWeight: 600, color: 'var(--warning)', fontSize: '0.85rem' }}>⚠️ Category Limit Rule: You can select the same wild category for a maximum of 2 matches per matchweek.</p>
              </div>

              {/* Consistency Bonus & Super Bonus */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--accent)' }}>
                <h4 style={{ color: 'var(--accent)', marginBottom: '0.5rem', fontSize: '1rem' }}>🎁 Consistency Bonus & ⚡ Super Bonus (1.5x Multiplier)</h4>
                <p style={{ marginBottom: '0.4rem' }}>
                  <strong>Consistency Bonus (+50 pts):</strong> If you score points in <strong>any 4 out of 5 prediction categories</strong> for a single match, you receive an extra <strong>+50 Bonus Points</strong>!
                </p>
                <p style={{ margin: 0 }}>
                  <strong>⚡ Super Bonus (1.5x Multiplier):</strong> If you score points in <strong>ALL 5 prediction categories</strong> in a single match, you unlock the <strong>Super Bonus</strong> ➔ a <strong>1.5x Multiplier</strong> applied to your overall points achieved in that match!
                </p>
              </div>

              {/* Captain Multiplier */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--warning)' }}>
                <h4 style={{ color: 'var(--warning)', marginBottom: '0.5rem', fontSize: '1rem' }}>★ Captain (2x Multiplier)</h4>
                <p>Select 1 match per matchweek as your Captain match. All match points earned from that game are multiplied by <strong>2x</strong>.</p>
              </div>

              {/* Gamble System */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--danger)' }}>
                <h4 style={{ color: 'var(--danger)', marginBottom: '0.5rem', fontSize: '1rem' }}>🎲 Gamble System Rules</h4>
                <p style={{ marginBottom: '0.4rem' }}>Stake standing points on 1 match per matchweek (Max 10% of total group points; capped at 500 pts for Top 50% players, 1000 pts for Bottom 50% players).</p>
                <ul style={{ paddingLeft: '1.2rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <li><strong>4 or 5 Categories Correct:</strong> Gamble Successful ➔ <span style={{ color: 'var(--success)', fontWeight: 700 }}>+Staked Points Added</span></li>
                  <li><strong>3 Categories Correct:</strong> Gamble Neutral ➔ <span style={{ color: 'var(--warning)', fontWeight: 700 }}>0 Net Change (Points Maintained)</span></li>
                  <li><strong>Less than 3 Categories Correct:</strong> Gamble Failed ➔ <span style={{ color: 'var(--danger)', fontWeight: 700 }}>-Staked Points Deducted</span></li>
                </ul>
              </div>

              {/* Power-Ups Feature */}
              <div style={{ background: 'rgba(236, 72, 153, 0.05)', padding: '1rem', borderRadius: '10px', border: '1px solid rgba(236, 72, 153, 0.25)', borderLeft: '4px solid #ec4899' }}>
                <h4 style={{ color: '#ec4899', marginBottom: '0.5rem', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  ⚡ Power-Ups
                </h4>
                <p style={{ marginBottom: '0.5rem', fontSize: '0.85rem' }}>
                  Spend your accumulated <strong>Battle Points (BP)</strong> to boost match scores or protect gambles! Active power-ups are <strong>marked in white</strong> on the match card and <strong>can be applied to multiple matches</strong> across the matchweek as long as you have enough Battle Points available.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', fontSize: '0.85rem' }}>
                  <div>
                    <strong style={{ color: '#ec4899' }}>💣 Bombs (1 BP per category):</strong> Doubles (<strong>2x</strong>) points earned in individual prediction categories (Match Result, Scoreline, First Goal, Greater Possession, Wild Category) on a match. The 2x Bomb multiplier applies directly to category points before match multipliers or bonuses.
                  </div>
                  <div>
                    <strong style={{ color: '#38bdf8' }}>2️⃣ Double (5 BP):</strong> Applies a <strong>2x Multiplier</strong> to the total base points earned on that match.
                  </div>
                  <div>
                    <strong style={{ color: '#a855f7' }}>3️⃣ Triple (10 BP):</strong> Applies a <strong>3x Multiplier</strong> to the total base points earned on that match.
                  </div>
                  <div>
                    <strong style={{ color: '#10b981' }}>🛡️ Shield (15 BP):</strong> Protects your staked points from loss if a <strong>Gamble</strong> on that match fails (resulting in <strong>0 net change</strong> instead of losing staked points).
                  </div>
                </div>
              </div>

              {/* Match Points Calculation Formula */}
              <div style={{ background: 'rgba(56, 189, 248, 0.05)', padding: '1.1rem', borderRadius: '10px', border: '1px solid rgba(56, 189, 248, 0.25)', borderLeft: '4px solid var(--primary)' }}>
                <h4 style={{ color: 'var(--primary)', marginBottom: '0.6rem', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  🧮 Match Points Calculation Formula
                </h4>
                <p style={{ marginBottom: '0.6rem', fontSize: '0.85rem', color: 'var(--text-main)' }}>
                  Total points earned for a single match are calculated step-by-step using the official scoring engine formula:
                </p>
                <div style={{ background: 'rgba(0,0,0,0.35)', padding: '0.85rem 1rem', borderRadius: '8px', fontFamily: 'monospace', fontSize: '0.8rem', lineHeight: '1.7', color: '#e2e8f0', marginBottom: '0.75rem', overflowX: 'auto', border: '1px solid rgba(255,255,255,0.08)' }}>
                  <div style={{ color: '#94a3b8', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Step 1: Category Sum (with Bombs)</div>
                  <div style={{ color: '#38bdf8', fontWeight: 600 }}>CategoryPoints = (Pts_Result × Bomb_Result) + (Pts_Scoreline × Bomb_Scoreline) + (Pts_FirstGoal × Bomb_FirstGoal) + (Pts_Possession × Bomb_Possession) + (Pts_Wild × Bomb_Wild)</div>

                  <div style={{ marginTop: '0.5rem', color: '#94a3b8', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Step 2: Add Bonus & Gamble</div>
                  <div style={{ color: '#f59e0b', fontWeight: 600 }}>BasePoints = CategoryPoints + ConsistencyBonus (+50 if ≥4 categories score &gt; 0) + GamblePoints</div>

                  <div style={{ marginTop: '0.5rem', color: '#94a3b8', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Step 3: Apply Match & Super Bonus Multipliers</div>
                  <div style={{ color: '#10b981', fontWeight: 700 }}>MultipliedPoints = Round( BasePoints × CaptainMult (2x) × DoubleMult (2x) × TripleMult (3x) × SuperBonusMult (1.5x if all 5 categories score &gt; 0) )</div>

                  <div style={{ marginTop: '0.5rem', color: '#94a3b8', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Step 4: Deduct Post-Deadline Penalty (if edited after Main Deadline)</div>
                  <div style={{ color: '#f87171', fontWeight: 700 }}>MatchTotal = MultipliedPoints − PostDeadlinePenalty (-50 for 1st edited match, -25 each additional)</div>
                </div>
                <ul style={{ paddingLeft: '1.2rem', display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  <li><strong>Bomb_Category:</strong> 2x if a Bomb power-up is active on that category, else 1x.</li>
                  <li><strong>Match Multipliers:</strong> Captain (2x), Double (2x), Triple (3x) multiply base match points.</li>
                  <li><strong>Super Bonus:</strong> 1.5x multiplier applied if all 5 categories earn &gt; 0 points.</li>
                  <li><strong>Post-Deadline Penalty:</strong> Deducted <em>after</em> all multipliers (e.g., 170 × 2 − 50 = 290 pts).</li>
                </ul>
              </div>

              {/* Single Main Deadline, Autofill & Post-Deadline Penalty Edits */}
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px', borderLeft: '4px solid var(--primary)' }}>
                <h4 style={{ color: 'var(--primary)', marginBottom: '0.5rem', fontSize: '1rem' }}>⏰ Single Main Deadline, Autofill & Post-Deadline Edits</h4>
                <p><strong>Main Deadline:</strong> Locks at the kickoff time of the first match. Unsubmitted players automatically receive Intelligent Default Predictions for all 5 matches:</p>
                <ul style={{ paddingLeft: '1.2rem', marginTop: '0.35rem', display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.85rem' }}>
                  <li>Team positioned higher in the points table at the start of the matchweek is autofilled for <strong>Match Result, First Goal, and Greater Possession</strong>.</li>
                  <li>Scoreline is filled <strong>3-0</strong> in favour of the higher ranked team, <strong>Safe bet</strong> is set to Home, and <strong>Wild Category</strong> remains None.</li>
                  <li><strong>Captain</strong> defaults to the last match; <strong>Gamble</strong> and <strong>Power-Ups</strong> remain unselected.</li>
                </ul>
                <p style={{ marginTop: '0.6rem', fontSize: '0.85rem' }}><strong>Post-Deadline Edits (With Penalty):</strong> After the Main Deadline, <strong>everyone</strong> (whether submitted early or autofilled) can still edit any match before that match&apos;s individual kickoff time for a points deduction applied after multipliers:</p>
                <ul style={{ paddingLeft: '1.2rem', marginTop: '0.25rem', display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.85rem' }}>
                  <li><strong>1 match changed:</strong> -50 pts</li>
                  <li><strong>2 matches changed:</strong> -75 pts</li>
                  <li><strong>3 matches changed:</strong> -100 pts</li>
                  <li><strong>4 matches changed:</strong> -125 pts</li>
                </ul>
                <p style={{ marginTop: '0.45rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  <strong>Per-Game Privacy:</strong> Everyone&apos;s predictions for each match remain hidden until that game&apos;s kickoff time.
                </p>
                <p style={{ marginTop: '0.35rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  <strong>Captain, Gamble &amp; Power-Ups After Main Deadline:</strong> If applied to a match that has already kicked off, they are locked. If applied to an upcoming match, you can shift them to another upcoming match (Gamble points cannot be modified, and already-activated Power-Ups cannot be deactivated). You can also activate <strong>new Power-Ups</strong> on upcoming matches by spending Battle Points. Any match affected by an edit, shift, or new activation counts toward the penalty.
                </p>
              </div>

            </div>

            <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
              <button
                className="btn btn-primary"
                style={{ padding: '0.65rem 2.25rem', fontWeight: 700 }}
                onClick={() => setShowRulesModal(false)}
              >
                Got it!
              </button>
            </div>
          </div>
        </div>
      )}

      {prediction?.isAutofilled && (
        <div className="card" style={{ background: 'rgba(56, 189, 248, 0.1)', color: 'var(--primary)', border: '1px solid rgba(56, 189, 248, 0.3)', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
          <AlertCircle size={16} /> Main deadline passed: default predictions were autofilled for all matches based on team standings.
        </div>
      )}

      {deadline1Passed && !allMatchesKickedOff && (
        <div className="card" style={{ background: 'rgba(245, 158, 11, 0.1)', color: 'var(--warning)', border: '1px solid rgba(245, 158, 11, 0.35)', marginBottom: '1.5rem', fontSize: '0.88rem', lineHeight: 1.5 }}>
          <div style={{ fontWeight: 700, marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <AlertCircle size={16} /> Post-Deadline Individual Match Editing (Penalty Active)
          </div>
          <div>
            You can edit prediction values for any upcoming match before its individual kickoff time, activate new Power-Ups on upcoming matches (costs BP), or shift Captain, Gamble, and active Power-Ups from an upcoming match to another upcoming match (marks both affected matches; Gamble points cannot change and active Power-Ups cannot be deactivated).
            Penalty deducted <strong>after multipliers</strong>: <strong>1 match: -50</strong> | <strong>2 matches: -75</strong> | <strong>3 matches: -100</strong> | <strong>4 matches: -125</strong>.
          </div>
          {getMovablePowerUps().length > 0 && (
            <div style={{ marginTop: '0.65rem', padding: '0.65rem 0.85rem', background: 'rgba(0,0,0,0.22)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.4rem' }}>
                ⚡ Shift Movable Power-Ups Between Upcoming Matches:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
                {getMovablePowerUps().map((pu, pIdx) => {
                  const currentMatchIdStr = pu.matchId.toString();
                  const upcomingOptions = (matchweek.matches || []).filter(m => !checkIfMatchLocked(m._id));
                  return (
                    <div key={`${currentMatchIdStr}-${pu.type}-${pu.category || ''}-${pIdx}`} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', background: 'rgba(255,255,255,0.04)', padding: '0.3rem 0.55rem', borderRadius: '6px' }}>
                      <span style={{ fontWeight: 700, color: 'var(--text-main)' }}>
                        {pu.type}{pu.type === 'Bomb' && pu.category ? ` (${pu.category})` : ''}:
                      </span>
                      <select
                        className="form-input"
                        style={{ padding: '0.2rem 0.4rem', fontSize: '0.75rem', width: 'auto', minWidth: '175px' }}
                        value={currentMatchIdStr}
                        onChange={(e) => shiftPowerUpToMatch(currentMatchIdStr, pu.type, pu.category || null, e.target.value)}
                      >
                        {upcomingOptions.map((m) => (
                          <option key={m._id} value={m._id.toString()}>
                            {m.homeTeam} vs {m.awayTeam}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div style={{ marginTop: '0.45rem', fontSize: '0.82rem', color: 'var(--text-main)' }}>
            Current post-deadline edits saved: <strong>{postDeadlineSummary.alreadyEditedCount}</strong> (-{postDeadlineSummary.existingPenalty} pts)
            {postDeadlineSummary.newlyChangedMatchIds.size > 0 && (
              <span style={{ color: 'var(--danger)', fontWeight: 700, marginLeft: '0.75rem' }}>
                • Pending save: {postDeadlineSummary.projectedEditedCount} match(es) modified ➔ Total Penalty: -{postDeadlineSummary.projectedPenalty} pts
              </span>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="card" style={{ background: 'var(--danger-glow)', color: 'var(--danger)', marginBottom: '1.5rem', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
          <AlertCircle size={16} style={{ marginRight: '0.5rem', verticalAlign: 'middle' }} /> {error}
        </div>
      )}

      {successMsg && (
        <div className="card" style={{ background: 'var(--success-glow)', color: 'var(--success)', marginBottom: '1.5rem', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
          <UserCheck size={16} style={{ marginRight: '0.5rem', verticalAlign: 'middle' }} /> {successMsg}
        </div>
      )}

      {prediction && (
        <div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', marginBottom: '2rem' }}>
            {prediction.predictions.map((singlePred, idx) => {
              const match = matchweek.matches[idx];
              if (!match) return null;

              const isMatchLocked = checkIfMatchLocked(match._id);
              const matchIdStr = match._id.toString();
              const isAlreadyPostEdited = Boolean(singlePred.isPostDeadlineEdited);
              const isPendingPostEdit = deadline1Passed && postDeadlineSummary.newlyChangedMatchIds.has(matchIdStr);
              const matchPenalty = Number(singlePred.postDeadlinePenalty) || 0;

              const isCaptain = prediction.captainMatchId === match._id;
              const isGamble = prediction.gamble?.active &&
                prediction.gamble?.matchId?.toString() === match._id.toString();

              const matchPowerUps = prediction.marketPowerUps.filter(
                (pu) => pu.matchId.toString() === match._id.toString()
              );

              const hasDouble = matchPowerUps.some(pu => pu.type === 'Double');
              const hasTriple = matchPowerUps.some(pu => pu.type === 'Triple');
              const hasShield = matchPowerUps.some(pu => pu.type === 'Shield');

              return (
                <div key={match._id} className="card" style={{
                  borderLeft: isCaptain ? '5px solid var(--warning)' : (isGamble ? '5px solid var(--danger)' : (match._id === matchweek.battleMatchId ? '5px solid var(--accent)' : '1px solid var(--border-color)')),
                  background: isGamble ? 'rgba(239, 68, 68, 0.01)' : 'var(--card-bg)',
                  opacity: isMatchLocked ? 0.75 : 1
                }}>
                  {/* Top Bar for Card */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <Calendar size={15} style={{ color: 'var(--text-muted)' }} />
                      <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                        {new Date(match.kickoffTime).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </span>
                      {match._id === matchweek.battleMatchId && (
                        <span className="badge badge-danger" style={{ fontSize: '0.65rem' }}>BATTLE MATCH</span>
                      )}
                      {isMatchLocked && (
                        <span className="badge badge-warning" style={{ fontSize: '0.65rem' }}>LOCKED (KICKED OFF)</span>
                      )}
                      {!isMatchLocked && deadline1Passed && (
                        <span className="badge badge-info" style={{ fontSize: '0.65rem' }}>EDITABLE (PENALTY)</span>
                      )}
                      {isAlreadyPostEdited && (
                        <span className="badge badge-danger" style={{ fontSize: '0.65rem' }}>EDITED (-{matchPenalty} PTS)</span>
                      )}
                      {!isAlreadyPostEdited && isPendingPostEdit && (
                        <span className="badge badge-danger" style={{ fontSize: '0.65rem' }}>PENDING EDIT</span>
                      )}
                    </div>

                    {/* Action buttons list */}
                    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      {/* Captain Button */}
                      <button
                        className={`btn ${isCaptain ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem', borderColor: isCaptain ? 'transparent' : 'rgba(245, 158, 11, 0.3)', color: isCaptain ? 'var(--bg-darker)' : 'var(--warning)' }}
                        onClick={() => {
                          if (isMatchLocked || isCaptainLockedPostDeadline) return;
                          setPrediction({ ...prediction, captainMatchId: match._id });
                        }}
                        disabled={isMatchLocked || isCaptainLockedPostDeadline}
                        title={isCaptainLockedPostDeadline ? 'Captain is locked because its match already kicked off' : 'Select Captain match (2x)'}
                      >
                        ★ Captain (2x)
                      </button>

                      {/* Gamble Button */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                        <button
                          className={`btn ${isGamble ? 'btn-primary' : 'btn-secondary'}`}
                          style={{
                            padding: '0.3rem 0.65rem',
                            fontSize: '0.75rem',
                            borderColor: isGamble ? 'transparent' : 'rgba(239, 68, 68, 0.3)',
                            color: isGamble ? 'var(--bg-darker)' : 'var(--danger)',
                            background: isGamble ? 'var(--danger)' : 'transparent'
                          }}
                          onClick={() => toggleGamble(match._id)}
                          disabled={isMatchLocked || isGambleLockedPostDeadline}
                          title={isGambleLockedPostDeadline ? 'Gamble cannot be activated or moved from a kicked-off match after Main Deadline' : 'Apply or move Gamble'}
                        >
                          🎲 Gamble
                        </button>

                        {isGamble && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                            <input
                              type="number"
                              min="1"
                              max={maxGamble}
                              className="form-input"
                              style={{ width: '70px', padding: '0.25rem 0.4rem', fontSize: '0.75rem', textAlign: 'center' }}
                              value={prediction.gamble?.points === 0 || prediction.gamble?.points === '' ? '' : prediction.gamble?.points}
                              placeholder="0"
                              onFocus={(e) => e.target.select()}
                              onChange={handleGamblePointsInputChange}
                              onBlur={handleGamblePointsInputChange}
                              disabled={deadline1Passed || isMatchLocked}
                              required
                            />
                          </div>
                        )}
                      </div>

                      {/* Power Ups */}
                      {/* Bombs Button & Dropdown (Just after Gamble button & before Double button) */}
                      {(() => {
                        const selectedBombCategories = (prediction.marketPowerUps || [])
                          .filter((pu) => pu.matchId.toString() === matchIdStr && pu.type === 'Bomb')
                          .map((pu) => pu.category);
                        const isDropdownOpen = openBombDropdownMatchId === matchIdStr;
                        const bombButtonDisabled = isMatchLocked;

                        return (
                          <div style={{ position: 'relative', display: 'inline-block' }}>
                            <button
                              className={`btn ${selectedBombCategories.length > 0 ? 'btn-accent' : 'btn-secondary'}`}
                              style={{
                                padding: '0.3rem 0.65rem',
                                fontSize: '0.75rem',
                                borderColor: selectedBombCategories.length > 0 ? 'var(--accent-glow)' : 'var(--border-color)',
                                color: '#ffffff',
                                background: selectedBombCategories.length > 0 ? 'var(--accent)' : 'transparent'
                              }}
                              onClick={() => {
                                if (bombButtonDisabled) return;
                                setOpenBombDropdownMatchId(isDropdownOpen ? null : matchIdStr);
                              }}
                              disabled={bombButtonDisabled}
                              title="Stake 1 BP per category to get a 2x points multiplier on that category"
                            >
                              💣 Bombs {selectedBombCategories.length > 0 ? `(${selectedBombCategories.length} BP)` : ''}
                            </button>

                            {isDropdownOpen && (
                              <div style={{
                                position: 'absolute',
                                top: '110%',
                                left: 0,
                                zIndex: 100,
                                background: 'rgba(15, 23, 42, 0.98)',
                                border: '1px solid var(--border-glow)',
                                borderRadius: '10px',
                                padding: '0.75rem',
                                minWidth: '210px',
                                boxShadow: '0 10px 25px rgba(0,0,0,0.6)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.5rem'
                              }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.35rem', marginBottom: '0.25rem' }}>
                                  <span style={{ fontWeight: 700, fontSize: '0.75rem', color: '#ffffff' }}>💣 Bombs (1 BP / cat)</span>
                                  <button
                                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.85rem' }}
                                    onClick={() => setOpenBombDropdownMatchId(null)}
                                  >
                                    ✕
                                  </button>
                                </div>

                                {[
                                  { key: 'Scoreline', label: 'Scoreline' },
                                  { key: 'Match Result', label: 'Match Result' },
                                  { key: 'First Goal', label: 'First Goal' },
                                  { key: 'Greater Possession', label: 'Greater Possession' },
                                  { key: 'Wild Prediction', label: 'Wild Prediction' }
                                ].map((catItem) => {
                                  const isChecked = selectedBombCategories.includes(catItem.key);
                                  return (
                                    <label key={catItem.key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem', cursor: isMatchLocked ? 'not-allowed' : 'pointer', userSelect: 'none', opacity: isMatchLocked ? 0.5 : 1 }}>
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => toggleBombCategory(match._id, catItem.key)}
                                        disabled={isMatchLocked}
                                      />
                                      <span style={{ color: isChecked ? '#ec4899' : 'var(--text-main)', fontWeight: isChecked ? 700 : 400 }}>
                                        {catItem.label} (+1 BP)
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      <button
                        className={`btn ${hasDouble ? 'btn-accent' : 'btn-secondary'}`}
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
                        onClick={() => togglePowerUp(match._id, 'Double')}
                        disabled={isMatchLocked}
                      >
                        Double (5 BP)
                      </button>
                      <button
                        className={`btn ${hasTriple ? 'btn-accent' : 'btn-secondary'}`}
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
                        onClick={() => togglePowerUp(match._id, 'Triple')}
                        disabled={isMatchLocked}
                      >
                        Triple (10 BP)
                      </button>
                      <button
                        className={`btn ${hasShield ? 'btn-accent' : 'btn-secondary'}`}
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
                        onClick={() => togglePowerUp(match._id, 'Shield')}
                        disabled={isMatchLocked}
                      >
                        Shield (15 BP)
                      </button>
                    </div>
                  </div>

                  {/* Team vs Team Header - Mobile Responsive */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '1rem', marginBottom: '1.25rem', flexWrap: 'wrap' }}>
                    <div style={{ textAlign: 'right', flex: '1 1 120px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                      <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>{match.homeTeam}</span>
                    </div>

                    <div style={{ fontWeight: 800, color: 'var(--text-muted)', fontSize: '0.9rem' }}>VS</div>

                    <div style={{ textAlign: 'left', flex: '1 1 120px', display: 'flex', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>{match.awayTeam}</span>
                    </div>
                  </div>

                  {/* Prediction Categories Grid */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>

                    {/* Scoreline */}
                    <div className="card" style={{ background: 'rgba(0, 0, 0, 0.2)', padding: '0.85rem' }}>
                      <label className="form-label" style={{ fontSize: '0.7rem' }}>Scoreline</label>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                        <input
                          type="number"
                          min="0"
                          className="form-input"
                          style={{ padding: '0.4rem', textAlign: 'center', width: '55px', fontSize: '1rem', fontWeight: 700 }}
                          value={singlePred.homeScore === 0 || singlePred.homeScore === '' ? '' : singlePred.homeScore}
                          placeholder="0"
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => handleCleanNumericChange(match._id, 'homeScore', e.target.value)}
                          disabled={isMatchLocked}
                        />
                        <span style={{ fontWeight: 700 }}>-</span>
                        <input
                          type="number"
                          min="0"
                          className="form-input"
                          style={{ padding: '0.4rem', textAlign: 'center', width: '55px', fontSize: '1rem', fontWeight: 700 }}
                          value={singlePred.awayScore === 0 || singlePred.awayScore === '' ? '' : singlePred.awayScore}
                          placeholder="0"
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => handleCleanNumericChange(match._id, 'awayScore', e.target.value)}
                          disabled={isMatchLocked}
                        />
                      </div>

                      <label className="form-label" style={{ fontSize: '0.7rem', marginTop: '0.6rem' }}>Safe Bet</label>
                      <select
                        className="form-input"
                        style={{ padding: '0.4rem', fontSize: '0.8rem' }}
                        value={singlePred.safeBet}
                        onChange={(e) => handlePredictionChange(match._id, 'safeBet', e.target.value)}
                        disabled={isMatchLocked}
                      >
                        <option value="Home">{match.homeTeam}</option>
                        <option value="Away">{match.awayTeam}</option>
                      </select>
                    </div>

                    {/* Match Result (Home, Away, Draw) */}
                    <div className="card" style={{ background: 'rgba(0, 0, 0, 0.2)', padding: '0.85rem' }}>
                      <label className="form-label" style={{ fontSize: '0.7rem' }}>Match Result</label>
                      <select
                        className="form-input"
                        style={{ marginTop: '0.25rem', fontSize: '0.85rem' }}
                        value={singlePred.result}
                        onChange={(e) => handlePredictionChange(match._id, 'result', e.target.value)}
                        disabled={isMatchLocked}
                      >
                        <option value="Home">{match.homeTeam} Win</option>
                        <option value="Away">{match.awayTeam} Win</option>
                        <option value="Draw">Draw</option>
                      </select>
                    </div>

                    {/* First Goal (Home, Away, No goal) */}
                    <div className="card" style={{ background: 'rgba(0, 0, 0, 0.2)', padding: '0.85rem' }}>
                      <label className="form-label" style={{ fontSize: '0.7rem' }}>First Goal</label>
                      <select
                        className="form-input"
                        style={{ marginTop: '0.25rem', fontSize: '0.85rem' }}
                        value={singlePred.firstGoal}
                        onChange={(e) => handlePredictionChange(match._id, 'firstGoal', e.target.value)}
                        disabled={isMatchLocked}
                      >
                        <option value="Home">{match.homeTeam}</option>
                        <option value="Away">{match.awayTeam}</option>
                        <option value="No goal">No goal</option>
                      </select>
                    </div>

                    {/* Greater Possession (Home, Away, Equal) */}
                    <div className="card" style={{ background: 'rgba(0, 0, 0, 0.2)', padding: '0.85rem' }}>
                      <label className="form-label" style={{ fontSize: '0.7rem' }}>Greater Possession</label>
                      <select
                        className="form-input"
                        style={{ marginTop: '0.25rem', fontSize: '0.85rem' }}
                        value={singlePred.possession}
                        onChange={(e) => handlePredictionChange(match._id, 'possession', e.target.value)}
                        disabled={isMatchLocked}
                      >
                        <option value="Home">{match.homeTeam}</option>
                        <option value="Away">{match.awayTeam}</option>
                        <option value="Equal">Equal Possession</option>
                      </select>
                    </div>

                    {/* Wild Prediction & Numeric Input */}
                    <div className="card" style={{ background: 'rgba(0, 0, 0, 0.2)', padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <div>
                        <label className="form-label" style={{ fontSize: '0.7rem' }}>Wild Prediction</label>
                        <select
                          className="form-input"
                          style={{ marginTop: '0.25rem', fontSize: '0.85rem' }}
                          value={singlePred.wildPredictionCategory || 'None'}
                          onChange={(e) => handlePredictionChange(match._id, 'wildPredictionCategory', e.target.value)}
                          disabled={isMatchLocked}
                        >
                          <option value="None">None</option>
                          <option value="Yellow Cards">Yellow Cards</option>
                          <option value="Offsides">Offsides</option>
                          <option value="Corners">Corners</option>
                          <option value="Total Shots">Total Shots</option>
                        </select>
                      </div>

                      {singlePred.wildPredictionCategory && singlePred.wildPredictionCategory !== 'None' && (
                        <div>
                          <label className="form-label" style={{ fontSize: '0.7rem' }}>Predicted Count</label>
                          <input
                            type="number"
                            min="0"
                            className="form-input"
                            style={{ marginTop: '0.25rem', fontSize: '0.85rem', textAlign: 'center' }}
                            value={singlePred.wildPredictionValue === 0 || singlePred.wildPredictionValue === '' ? '' : singlePred.wildPredictionValue}
                            placeholder="0"
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => handleCleanNumericChange(match._id, 'wildPredictionValue', e.target.value)}
                            disabled={isMatchLocked}
                          />
                        </div>
                      )}
                    </div>

                  </div>
                </div>
              );
            })}
          </div>

          {/* BOTTOM SUBMIT BUTTON */}
          <div className="card" style={{
            marginTop: '2rem',
            padding: '1.5rem',
            background: 'rgba(15, 23, 42, 0.95)',
            border: '1px solid var(--border-glow)',
            textAlign: 'center'
          }}>
            <button
              className={`btn ${isLocked ? 'btn-secondary' : 'btn-primary'}`}
              style={{
                padding: '0.85rem 2.5rem',
                fontSize: '1.05rem',
                fontWeight: 800,
                width: '100%',
                maxWidth: '450px',
                margin: '0 auto',
                boxShadow: isLocked ? 'none' : '0 0 20px rgba(56, 189, 248, 0.3)'
              }}
              onClick={handleSubmitPredictions}
              disabled={submitting || isLocked}
            >
              {submitting
                ? 'Saving...'
                : (deadline1Passed && !isLocked
                    ? (postDeadlineSummary.newlyChangedMatchIds.size > 0
                        ? `Save Post-Deadline Edits (-${postDeadlineSummary.projectedPenalty} pts Penalty)`
                        : 'Save Post-Deadline Edits (Edit an Upcoming Match Above)')
                    : 'Submit / Save Predictions')}
            </button>
          </div>

        </div>
      )}
    </div>
  );
}

export default PredictionForm;
