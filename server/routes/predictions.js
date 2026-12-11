const express = require('express');
const router = express.Router();
const Prediction = require('../models/Prediction');
const Matchweek = require('../models/Matchweek');
const GroupStanding = require('../models/GroupStanding');
const Group = require('../models/Group');
const { auth } = require('../middleware/auth');
const { generateIntelligentDefaultPrediction } = require('../utils/autofillHelper');

function getMatchweekDeadline(matchweek) {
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

function normalizeWildCategory(cat) {
  return cat && cat !== '' ? cat : 'None';
}

function haveMatchPredictionValuesChanged(origPred, newPred) {
  if (!origPred || !newPred) return true;
  const origHome = Math.abs(Number(origPred.homeScore) || 0);
  const origAway = Math.abs(Number(origPred.awayScore) || 0);
  const newHome = Math.abs(Number(newPred.homeScore) || 0);
  const newAway = Math.abs(Number(newPred.awayScore) || 0);
  const origWildCat = normalizeWildCategory(origPred.wildPredictionCategory);
  const newWildCat = normalizeWildCategory(newPred.wildPredictionCategory);
  const origWildVal = origWildCat === 'None' ? 0 : Math.abs(Number(origPred.wildPredictionValue) || 0);
  const newWildVal = newWildCat === 'None' ? 0 : Math.abs(Number(newPred.wildPredictionValue) || 0);

  return (
    origPred.result !== newPred.result ||
    origHome !== newHome ||
    origAway !== newAway ||
    origPred.safeBet !== newPred.safeBet ||
    origPred.firstGoal !== newPred.firstGoal ||
    origPred.possession !== newPred.possession ||
    origWildCat !== newWildCat ||
    origWildVal !== newWildVal
  );
}

function groupPowerUpsByTypeCategory(list = []) {
  const counts = {};
  const perMatch = {};
  const seen = new Set();

  for (const pu of list || []) {
    const mIdStr = pu.matchId ? pu.matchId.toString() : '';
    const type = pu.type || '';
    const category = type === 'Bomb' ? (pu.category || '') : '';
    const dedupKey = `${mIdStr}|${type}|${category}`;
    if (seen.has(dedupKey)) {
      return { duplicate: true };
    }
    seen.add(dedupKey);

    const tcKey = `${type}|${category}`;
    counts[tcKey] = (counts[tcKey] || 0) + 1;
    if (!perMatch[mIdStr]) perMatch[mIdStr] = [];
    perMatch[mIdStr].push(tcKey);
  }

  for (const mIdStr of Object.keys(perMatch)) {
    perMatch[mIdStr].sort();
  }

  return { duplicate: false, counts, perMatch };
}

function calculatePowerUpCost(powerUpsList) {
  let cost = 0;
  if (!powerUpsList) return 0;
  powerUpsList.forEach((pu) => {
    if (pu.type === 'Double') cost += 5;
    if (pu.type === 'Triple') cost += 10;
    if (pu.type === 'Shield') cost += 15;
    if (pu.type === 'Bomb') cost += 1;
  });
  return cost;
}

function calculatePenaltyForEditedCount(count) {
  if (!count || count <= 0) return 0;
  return 50 + (count - 1) * 25;
}

// @route   GET api/predictions/my/:matchweekId
// @desc    Get current user's predictions for a matchweek in a group
// @access  Private
router.get('/my/:matchweekId', auth, async (req, res) => {
  const { groupId } = req.query;

  try {
    if (!groupId) {
      return res.status(400).json({ message: 'groupId query parameter is required.' });
    }

    const matchweek = await Matchweek.findById(req.params.matchweekId);
    if (!matchweek) {
      return res.status(404).json({ message: 'Matchweek not found.' });
    }

    // Verify membership
    const group = await Group.findById(groupId);
    if (!group || !group.members.some(id => id.toString() === req.user.id)) {
      return res.status(403).json({ message: 'Access denied. You are not a member of this group.' });
    }

    const d1 = getMatchweekDeadline(matchweek);
    const now = new Date();

    let prediction = await Prediction.findOne({
      groupId,
      userId: req.user.id,
      matchweekId: req.params.matchweekId
    });

    if (!prediction) {
      if (now > d1) {
        // Automatically generate intelligent default predictions for player who missed Deadline 1
        const defaultData = await generateIntelligentDefaultPrediction(groupId, matchweek, req.user.id);
        prediction = new Prediction(defaultData);
        await prediction.save();
      } else {
        const predictionsTemplate = matchweek.matches.map((m) => ({
          matchId: m._id,
          result: 'Home',
          homeScore: 0,
          awayScore: 0,
          safeBet: 'Home',
          firstGoal: 'Home',
          possession: 'Home',
          wildPredictionCategory: 'None',
          wildPredictionValue: 0
        }));

        prediction = new Prediction({
          groupId,
          userId: req.user.id,
          matchweekId: req.params.matchweekId,
          isSubmitted: false,
          predictions: predictionsTemplate,
          captainMatchId: matchweek.matches[0] ? matchweek.matches[0]._id : null
        });

        await prediction.save();
      }
    } else if (now > d1 && !prediction.isSubmitted) {
      // If user had an unsubmitted draft when Deadline 1 passed, replace with intelligent defaults
      const defaultData = await generateIntelligentDefaultPrediction(groupId, matchweek, req.user.id);
      prediction.predictions = defaultData.predictions;
      prediction.captainMatchId = defaultData.captainMatchId;
      prediction.isSubmitted = true;
      prediction.isAutofilled = true;
      await prediction.save();
    }

    res.json(prediction);
  } catch (error) {
    res.status(500).json({ message: 'Server error retrieving predictions.', error: error.message });
  }
});

// @route   POST api/predictions/submit/:matchweekId
// @desc    Submit / Save prediction draft for a group
// @access  Private
router.post('/submit/:matchweekId', auth, async (req, res) => {
  const { groupId, predictions, captainMatchId, gamble, marketPowerUps, isFinalSubmission } = req.body;

  try {
    if (!groupId) {
      return res.status(400).json({ message: 'groupId is required.' });
    }

    const matchweek = await Matchweek.findById(req.params.matchweekId);
    if (!matchweek) {
      return res.status(404).json({ message: 'Matchweek not found.' });
    }

    const group = await Group.findById(groupId);
    if (!group || !group.members.some(id => id.toString() === req.user.id)) {
      return res.status(403).json({ message: 'Access denied. You are not a member of this group.' });
    }

    const d1 = getMatchweekDeadline(matchweek);
    const now = new Date();
    const isPostDeadline = now > d1;

    let predictionDoc = await Prediction.findOne({
      groupId,
      userId: req.user.id,
      matchweekId: req.params.matchweekId
    });

    if (isPostDeadline && (!predictionDoc || !predictionDoc.isSubmitted)) {
      const defaultData = await generateIntelligentDefaultPrediction(groupId, matchweek, req.user.id);
      if (!predictionDoc) {
        predictionDoc = new Prediction(defaultData);
      } else {
        predictionDoc.predictions = defaultData.predictions;
        predictionDoc.captainMatchId = defaultData.captainMatchId;
        predictionDoc.gamble = defaultData.gamble;
        predictionDoc.marketPowerUps = defaultData.marketPowerUps;
        predictionDoc.isSubmitted = true;
        predictionDoc.isAutofilled = true;
      }
      await predictionDoc.save();
    }

    if (!predictionDoc) {
      predictionDoc = new Prediction({
        groupId,
        userId: req.user.id,
        matchweekId: req.params.matchweekId
      });
    }

    if (isPostDeadline) {
      if (!predictions || predictions.length !== matchweek.matches.length) {
        return res.status(400).json({ message: `You must provide predictions for all ${matchweek.matches.length} matches.` });
      }

      const kickedOffMap = {};
      for (const m of matchweek.matches) {
        const mIdStr = m._id.toString();
        const matchKickoff = m.kickoffTime ? new Date(m.kickoffTime) : d1;
        kickedOffMap[mIdStr] = now >= matchKickoff;
      }

      const postDeadlineChangedMatchIds = new Set();

      // 1. Captain: locked if current match kicked off; otherwise can shift to another upcoming match (marks both matches)
      const origCapStr = predictionDoc.captainMatchId ? predictionDoc.captainMatchId.toString() : '';
      const newCapStr = captainMatchId ? captainMatchId.toString() : '';
      if (origCapStr !== newCapStr) {
        if (!origCapStr || !newCapStr || !(newCapStr in kickedOffMap)) {
          return res.status(400).json({ message: 'Invalid Captain match selection.' });
        }
        if (kickedOffMap[origCapStr]) {
          return res.status(400).json({ message: 'Captain cannot be moved because its current match has already kicked off.' });
        }
        if (kickedOffMap[newCapStr]) {
          return res.status(400).json({ message: 'Captain cannot be moved to a match that has already kicked off.' });
        }
        postDeadlineChangedMatchIds.add(origCapStr);
        postDeadlineChangedMatchIds.add(newCapStr);
      }

      // 2. Gamble: cannot activate/deactivate or modify points; can shift match if current & target matches are upcoming (marks both)
      const origGambleActive = Boolean(predictionDoc.gamble?.active);
      const newGambleActive = Boolean(gamble?.active);
      if (origGambleActive !== newGambleActive) {
        return res.status(400).json({ message: 'Gamble cannot be activated or deactivated after the main deadline.' });
      }
      if (origGambleActive) {
        const origGamblePts = Math.abs(Number(predictionDoc.gamble?.points) || 0);
        const newGamblePts = Math.abs(Number(gamble?.points) || 0);
        if (origGamblePts !== newGamblePts) {
          return res.status(400).json({ message: 'Gamble points value cannot be modified after the main deadline.' });
        }
        const origGambleMatchStr = predictionDoc.gamble?.matchId ? predictionDoc.gamble.matchId.toString() : '';
        const newGambleMatchStr = gamble?.matchId ? gamble.matchId.toString() : '';
        if (origGambleMatchStr !== newGambleMatchStr) {
          if (!newGambleMatchStr || !(newGambleMatchStr in kickedOffMap)) {
            return res.status(400).json({ message: 'Invalid Gamble target match.' });
          }
          if (kickedOffMap[origGambleMatchStr]) {
            return res.status(400).json({ message: 'Gamble cannot be moved because its current match has already kicked off.' });
          }
          if (kickedOffMap[newGambleMatchStr]) {
            return res.status(400).json({ message: 'Gamble cannot be moved to a match that has already kicked off.' });
          }
          postDeadlineChangedMatchIds.add(origGambleMatchStr);
          postDeadlineChangedMatchIds.add(newGambleMatchStr);
        }
      }

      // 3. Power-Ups: activated power-ups cannot be deactivated (counts cannot decrease),
      // can be shifted between upcoming matches or newly activated on upcoming matches (charging BP)
      const origPUGroups = groupPowerUpsByTypeCategory(predictionDoc.marketPowerUps);
      const newPUGroups = groupPowerUpsByTypeCategory(marketPowerUps);
      if (newPUGroups.duplicate) {
        return res.status(400).json({ message: 'Duplicate power-up on the same match is not allowed.' });
      }
      for (const tcKey of Object.keys(origPUGroups.counts || {})) {
        if ((newPUGroups.counts[tcKey] || 0) < origPUGroups.counts[tcKey]) {
          return res.status(400).json({
            message: 'Activated Power-Ups cannot be deactivated after the main deadline. You may shift them to another upcoming match or activate new ones.'
          });
        }
      }
      for (const m of matchweek.matches) {
        const mIdStr = m._id.toString();
        const origList = origPUGroups.perMatch[mIdStr] || [];
        const newList = newPUGroups.perMatch[mIdStr] || [];
        if (JSON.stringify(origList) !== JSON.stringify(newList)) {
          if (kickedOffMap[mIdStr]) {
            return res.status(400).json({
              message: `Power-Ups on ${m.homeTeam} vs ${m.awayTeam} are locked because that match has already kicked off.`
            });
          }
          postDeadlineChangedMatchIds.add(mIdStr);
        }
      }

      const oldCost = calculatePowerUpCost(predictionDoc.marketPowerUps);
      const newCost = calculatePowerUpCost(marketPowerUps);
      const netCost = newCost - oldCost;
      let postDeadlineStanding = null;
      if (netCost > 0) {
        postDeadlineStanding = await GroupStanding.findOne({ groupId, userId: req.user.id });
        if (!postDeadlineStanding) {
          return res.status(400).json({ message: 'Group standing not found for this user.' });
        }
        if (postDeadlineStanding.battlePoints < netCost) {
          return res.status(400).json({
            message: `Insufficient Battle Points. Net cost: ${netCost} BP, Available: ${postDeadlineStanding.battlePoints} BP.`
          });
        }
      }

      // Validate wild prediction category counts: max 2 matches per wild category
      const catCounts = {};
      for (const p of predictions) {
        const cat = normalizeWildCategory(p.wildPredictionCategory);
        if (cat !== 'None') {
          catCounts[cat] = (catCounts[cat] || 0) + 1;
          if (catCounts[cat] > 2) {
            return res.status(400).json({ message: `You can select "${cat}" as the wild category for a maximum of 2 matches per matchweek.` });
          }
        }
      }

      // 4. Per-match prediction value changes
      const updatedPredictions = [];

      for (let i = 0; i < matchweek.matches.length; i++) {
        const match = matchweek.matches[i];
        const mIdStr = match._id.toString();
        const origPred = predictionDoc.predictions.find(p => p.matchId && p.matchId.toString() === mIdStr) || predictionDoc.predictions[i];
        const newPred = predictions.find(p => p.matchId && p.matchId.toString() === mIdStr) || predictions[i];

        if (!newPred) {
          return res.status(400).json({ message: `Missing prediction data for match ${match.homeTeam} vs ${match.awayTeam}.` });
        }

        const valChanged = haveMatchPredictionValuesChanged(origPred, newPred);
        if (valChanged && kickedOffMap[mIdStr]) {
          return res.status(400).json({
            message: `Match #${i + 1} (${match.homeTeam} vs ${match.awayTeam}) has already kicked off and is permanently locked.`
          });
        }

        if (valChanged) {
          postDeadlineChangedMatchIds.add(mIdStr);
        }

        const isEdited = Boolean(origPred?.isPostDeadlineEdited) || postDeadlineChangedMatchIds.has(mIdStr);
        const sanitizedWildCat = normalizeWildCategory(newPred.wildPredictionCategory);

        updatedPredictions.push({
          matchId: match._id,
          result: newPred.result,
          homeScore: Math.abs(Number(newPred.homeScore) || 0),
          awayScore: Math.abs(Number(newPred.awayScore) || 0),
          safeBet: newPred.safeBet,
          firstGoal: newPred.firstGoal,
          possession: newPred.possession,
          wildPredictionCategory: sanitizedWildCat,
          wildPredictionValue: sanitizedWildCat === 'None' ? 0 : Math.abs(Number(newPred.wildPredictionValue) || 0),
          isAutofilled: valChanged ? false : Boolean(origPred?.isAutofilled),
          isPostDeadlineEdited: isEdited,
          postDeadlinePenalty: Number(origPred?.postDeadlinePenalty) || 0
        });
      }

      if (postDeadlineChangedMatchIds.size === 0) {
        return res.json({ message: 'No prediction changes detected.', prediction: predictionDoc });
      }

      const editedCount = updatedPredictions.filter(p => p.isPostDeadlineEdited).length;
      const totalPenalty = calculatePenaltyForEditedCount(editedCount);

      // Reconcile per-match penalties cleanly so their sum always equals totalPenalty (-50 for 1st, -25 per additional)
      let firstAssigned = updatedPredictions.some(p => p.isPostDeadlineEdited && p.postDeadlinePenalty >= 50);
      for (const up of updatedPredictions) {
        if (!up.isPostDeadlineEdited) {
          up.postDeadlinePenalty = 0;
        } else if (up.postDeadlinePenalty >= 50) {
          up.postDeadlinePenalty = 50;
        } else if (!firstAssigned) {
          up.postDeadlinePenalty = 50;
          firstAssigned = true;
        } else {
          up.postDeadlinePenalty = 25;
        }
      }

      predictionDoc.predictions = updatedPredictions;
      predictionDoc.captainMatchId = newCapStr || predictionDoc.captainMatchId;
      if (origGambleActive) {
        predictionDoc.gamble = {
          active: true,
          points: Math.abs(Number(predictionDoc.gamble.points) || 0),
          matchId: gamble.matchId
        };
      }
      predictionDoc.marketPowerUps = (marketPowerUps || []).map(pu => ({
        matchId: pu.matchId,
        type: pu.type,
        category: pu.type === 'Bomb' ? (pu.category || null) : null
      }));
      predictionDoc.isSubmitted = true;
      predictionDoc.isAutofilled = updatedPredictions.some(p => p.isAutofilled);
      predictionDoc.postDeadlineEditedCount = editedCount;
      predictionDoc.postDeadlinePenaltyTotal = totalPenalty;

      if (postDeadlineStanding && netCost > 0) {
        postDeadlineStanding.battlePoints -= netCost;
        await postDeadlineStanding.save();
      }

      await predictionDoc.save();
      return res.json({
        message: `Post-deadline changes saved! (${editedCount} match${editedCount > 1 ? 'es' : ''} modified: -${totalPenalty} pts penalty applied)`,
        prediction: predictionDoc
      });
    }

    // Calculate net cost differences of powerups (refunding old, charging new)
    const oldCost = calculatePowerUpCost(predictionDoc.marketPowerUps);
    const newCost = calculatePowerUpCost(marketPowerUps);
    const netCost = newCost - oldCost;

    const standing = await GroupStanding.findOne({ groupId, userId: req.user.id });
    if (!standing) {
      return res.status(400).json({ message: 'Group standing not found for this user.' });
    }

    if (standing.battlePoints < netCost) {
      return res.status(400).json({
        message: `Insufficient Battle Points. Net cost: ${netCost} BP, Available: ${standing.battlePoints} BP.`
      });
    }

    // Validate predictions counts & details
    if (!predictions || predictions.length !== matchweek.matches.length) {
      return res.status(400).json({ message: `You must provide predictions for all ${matchweek.matches.length} matches.` });
    }

    if (!captainMatchId) {
      return res.status(400).json({ message: 'You must select a Captain match.' });
    }

    // Validate Gamble limits
    if (gamble && gamble.active) {
      if (!gamble.matchId) {
        return res.status(400).json({ message: 'Please select a match to gamble on.' });
      }
      if (gamble.points <= 0) {
        return res.status(400).json({ message: 'Gamble points must be greater than 0.' });
      }

      let maxAllowedGamble = Math.floor(standing.totalPoints * 0.10);
      if (maxAllowedGamble < 10) {
        maxAllowedGamble = Math.max(0, maxAllowedGamble);
      }

      const totalGroupUsers = group.members.length;
      if (standing.rank !== null) {
        if (standing.rank <= 5) {
          maxAllowedGamble = Math.min(maxAllowedGamble, 500);
        } else {
          const bottomThreshold = totalGroupUsers - 5;
          if (standing.rank > bottomThreshold) {
            maxAllowedGamble = Math.min(maxAllowedGamble, 1000);
          }
        }
      }

      if (gamble.points > maxAllowedGamble) {
        return res.status(400).json({
          message: `Gamble points exceed your allowed limit. Your max gamble limit in this group is ${maxAllowedGamble} points.`
        });
      }
    }

    // Validate wild prediction category counts: max 2 matches per wild category
    const catCounts = {};
    for (const p of predictions) {
      const cat = p.wildPredictionCategory;
      if (cat && cat !== 'None') {
        catCounts[cat] = (catCounts[cat] || 0) + 1;
        if (catCounts[cat] > 2) {
          return res.status(400).json({ message: `You can select "${cat}" as the wild category for a maximum of 2 matches per matchweek.` });
        }
      }
    }

    // Sanitize numeric fields & set per-match isAutofilled status (before Main Deadline)
    const sanitizedPredictions = predictions.map((p) => ({
      ...p,
      homeScore: Math.abs(Number(p.homeScore) || 0),
      awayScore: Math.abs(Number(p.awayScore) || 0),
      wildPredictionValue: Math.abs(Number(p.wildPredictionValue) || 0),
      isAutofilled: false,
      isPostDeadlineEdited: false,
      postDeadlinePenalty: 0
    }));

    let sanitizedGamble = gamble;
    if (sanitizedGamble && sanitizedGamble.active) {
      sanitizedGamble.points = Math.abs(Number(sanitizedGamble.points) || 0);
    }

    // Apply updates
    predictionDoc.predictions = sanitizedPredictions;
    predictionDoc.captainMatchId = captainMatchId;
    predictionDoc.gamble = sanitizedGamble;
    predictionDoc.marketPowerUps = marketPowerUps || [];
    predictionDoc.isSubmitted = true;
    predictionDoc.isAutofilled = sanitizedPredictions.some(p => p.isAutofilled);
    predictionDoc.postDeadlineEditedCount = 0;
    predictionDoc.postDeadlinePenaltyTotal = 0;

    // Deduct net Battle Points cost
    standing.battlePoints -= netCost;
    await standing.save();

    await predictionDoc.save();
    res.json({ message: 'Predictions submitted/updated successfully!', prediction: predictionDoc });
  } catch (error) {
    res.status(500).json({ message: 'Server error saving predictions.', error: error.message });
  }
});

// @route   GET api/predictions/matchweek/:matchweekId
// @desc    Get all predictions for a matchweek (hides answers if deadline not passed)
// @access  Private
router.get('/matchweek/:matchweekId', auth, async (req, res) => {
  const { groupId } = req.query;

  try {
    if (!groupId) {
      return res.status(400).json({ message: 'groupId query parameter is required.' });
    }

    const matchweek = await Matchweek.findById(req.params.matchweekId);
    if (!matchweek) {
      return res.status(404).json({ message: 'Matchweek not found.' });
    }

    const group = await Group.findById(groupId);
    const adminIdStr = group?.adminId?._id ? group.adminId._id.toString() : group?.adminId?.toString();
    const isMemberOrAdmin = group && (group.members.some(id => id.toString() === req.user.id) || adminIdStr === req.user.id || req.user.role === 'admin');
    if (!group || !isMemberOrAdmin) {
      return res.status(403).json({ message: 'Access denied. You are not a member or admin of this group.' });
    }

    const { syncSingleMatchweek } = require('../utils/autoResultFetcher');

    const d1 = getMatchweekDeadline(matchweek);
    const now = new Date();
    const deadlinePassed = now > d1;

    // Sync active matchweek results on load/refresh after deadline 1 (awaited with safety timeout for serverless)
    if (deadlinePassed && matchweek.status === 'active') {
      try {
        await Promise.race([
          syncSingleMatchweek(matchweek, group),
          new Promise(resolve => setTimeout(resolve, 6000))
        ]);
      } catch (e) {
        console.error('Live sync error:', e);
      }
    }

    let predictions = await Prediction.find({ groupId, matchweekId: req.params.matchweekId })
      .populate('userId', 'username');

    // IF DEADLINE 1 HAS PASSED: Ensure EVERY member of group.members has a submitted prediction (autofill if missing or unsubmitted)
    if (deadlinePassed && group.members && group.members.length > 0) {
      const submittedUserIds = new Set(
        predictions
          .filter(p => p.isSubmitted)
          .map(p => (p.userId?._id ? p.userId._id.toString() : p.userId?.toString()))
      );

      let needsReFetch = false;
      for (const memberId of group.members) {
        const mIdStr = memberId.toString();
        if (!submittedUserIds.has(mIdStr)) {
          try {
            let predDoc = await Prediction.findOne({
              groupId,
              matchweekId: req.params.matchweekId,
              userId: memberId
            });

            const defaultData = await generateIntelligentDefaultPrediction(groupId, matchweek, memberId);

            if (!predDoc) {
              predDoc = new Prediction(defaultData);
              await predDoc.save();
            } else if (!predDoc.isSubmitted) {
              predDoc.predictions = defaultData.predictions;
              predDoc.captainMatchId = defaultData.captainMatchId;
              predDoc.gamble = defaultData.gamble;
              predDoc.marketPowerUps = defaultData.marketPowerUps;
              predDoc.isSubmitted = true;
              predDoc.isAutofilled = true;
              await predDoc.save();
            }
            needsReFetch = true;
          } catch (err) {
            console.error(`Error auto-generating default predictions for member ${mIdStr}:`, err);
          }
        }
      }

      if (needsReFetch) {
        predictions = await Prediction.find({ groupId, matchweekId: req.params.matchweekId })
          .populate('userId', 'username');
      }
    }

    if (!deadlinePassed) {
      const safePredictions = predictions.map((p) => {
        return {
          _id: p._id,
          userId: p.userId,
          matchweekId: p.matchweekId,
          isSubmitted: p.isSubmitted,
          isAutofilled: p.isAutofilled,
          predictions: [],
          captainMatchId: null,
          gamble: { active: p.gamble ? p.gamble.active : false },
          marketPowerUps: []
        };
      });
      return res.json({ deadlinePassed: false, lockedMatchIds: (matchweek.matches || []).map(m => m._id.toString()), predictions: safePredictions });
    }

    // Helper to test single match default prediction pattern
    const isSingleMatchDefaultPattern = (mP) => {
      if (!mP) return false;
      const isDefaultScore = (mP.homeScore === 3 && mP.awayScore === 0) || (mP.homeScore === 0 && mP.awayScore === 3) || (mP.homeScore === 1 && mP.awayScore === 0);
      const isDefaultSafe = mP.safeBet === 'Home';
      const isDefaultWild = !mP.wildPredictionCategory || mP.wildPredictionCategory === 'None';
      return isDefaultScore && isDefaultSafe && isDefaultWild;
    };

    // Helper to test if prediction doc was autofilled due to missing Main Deadline
    const isDocAutofilledPattern = (predDoc) => {
      if (!predDoc) return false;
      if (predDoc.isAutofilled) return true;
      if (predDoc.predictions && predDoc.predictions.length >= 3) {
        return predDoc.predictions.slice(0, 3).every(isSingleMatchDefaultPattern);
      }
      return false;
    };

    // Populate and format predictions with accurate per-match and doc-level isAutofilled status
    const formatPredictionsList = (predsList) => {
      return predsList.map(p => {
        const plain = p.toObject ? p.toObject() : { ...p };
        const docAutofilled = isDocAutofilledPattern(plain);

        const formattedMatchPreds = (plain.predictions || []).map((mP, idx) => {
          let matchAutofilled = false;
          if (mP.isAutofilled === true) {
            matchAutofilled = true;
          } else if (mP.isAutofilled === false) {
            matchAutofilled = false;
          } else if (docAutofilled) {
            if (idx < 3) {
              matchAutofilled = true;
            } else {
              matchAutofilled = isSingleMatchDefaultPattern(mP);
            }
          }
          return { ...mP, isAutofilled: matchAutofilled };
        });

        return {
          ...plain,
          isAutofilled: docAutofilled,
          predictions: formattedMatchPreds
        };
      });
    };

    const formattedAllPredictions = formatPredictionsList(predictions);

    // Every match is masked for other players until its individual kickoff time passes
    const lockedMatchIds = (matchweek.matches || [])
      .filter(m => !m.kickoffTime || now < new Date(m.kickoffTime))
      .map(m => m._id.toString());

    if (lockedMatchIds.length === 0) {
      return res.json({ deadlinePassed: true, lockedMatchIds: [], predictions: formattedAllPredictions, matchweek });
    }

    const processedPredictions = formattedAllPredictions.map((p) => {
      const pUserIdStr = p.userId?._id ? p.userId._id.toString() : p.userId?.toString();
      // Keep requesting user's own predictions visible to themselves
      if (pUserIdStr === req.user.id) {
        return p;
      }

      const sanitizedPredictions = (p.predictions || []).map((singleP) => {
        const mIdStr = singleP.matchId ? singleP.matchId.toString() : '';
        if (lockedMatchIds.includes(mIdStr)) {
          return {
            ...singleP,
            result: 'Locked',
            homeScore: null,
            awayScore: null,
            safeBet: null,
            firstGoal: 'Locked',
            possession: 'Locked',
            wildPredictionCategory: 'None',
            wildPredictionValue: null,
            isLockedWindow: true
          };
        }
        return singleP;
      });

      let sanitizedCaptainId = p.captainMatchId;
      if (sanitizedCaptainId && lockedMatchIds.includes(sanitizedCaptainId.toString())) {
        sanitizedCaptainId = null;
      }

      let sanitizedGamble = p.gamble;
      if (sanitizedGamble && sanitizedGamble.matchId && lockedMatchIds.includes(sanitizedGamble.matchId.toString())) {
        sanitizedGamble = { active: false, points: 0, matchId: null };
      }

      const sanitizedPowerUps = (p.marketPowerUps || []).filter(
        pu => !pu.matchId || !lockedMatchIds.includes(pu.matchId.toString())
      );

      return {
        ...p,
        predictions: sanitizedPredictions,
        captainMatchId: sanitizedCaptainId,
        gamble: sanitizedGamble,
        marketPowerUps: sanitizedPowerUps
      };
    });

    res.json({ deadlinePassed: true, lockedMatchIds, predictions: processedPredictions, matchweek });
  } catch (error) {
    res.status(500).json({ message: 'Server error retrieving predictions.', error: error.message });
  }
});

module.exports = router;
