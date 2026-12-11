const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

jest.mock('../middleware/auth', () => ({
  auth: (req, res, next) => {
    req.user = { id: req.headers['x-test-user-id'] || 'user1', role: 'player' };
    next();
  }
}));

const mockMatchweekFindById = jest.fn();
const mockGroupFindById = jest.fn();
const mockPredictionFindOne = jest.fn();
const mockPredictionFind = jest.fn();
const mockStandingFindOne = jest.fn();
const mockGenerateAutofill = jest.fn();

jest.mock('../models/Matchweek', () => ({
  findById: (...args) => mockMatchweekFindById(...args)
}));

jest.mock('../models/Group', () => ({
  findById: (...args) => mockGroupFindById(...args)
}));

jest.mock('../models/GroupStanding', () => ({
  findOne: (...args) => mockStandingFindOne(...args)
}));

jest.mock('../utils/autofillHelper', () => ({
  generateIntelligentDefaultPrediction: (...args) => mockGenerateAutofill(...args)
}));

jest.mock('../utils/autoResultFetcher', () => ({
  syncSingleMatchweek: jest.fn().mockResolvedValue({ syncCount: 0, completed: false })
}));

jest.mock('../models/Prediction', () => {
  const ctor = jest.fn().mockImplementation(function (data) {
    Object.assign(this, data);
    this.save = jest.fn().mockResolvedValue(this);
    this.toObject = () => ({ ...this });
  });
  ctor.findOne = (...args) => mockPredictionFindOne(...args);
  ctor.find = (...args) => mockPredictionFind(...args);
  return ctor;
});

const predictionsRouter = require('./predictions');
const { scoreUserPrediction } = require('../utils/scoringEngine');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/predictions', predictionsRouter);
  return app;
}

function makeIds(n = 5) {
  return Array.from({ length: n }, () => new mongoose.Types.ObjectId());
}

function makeBasePredictions(matchIds) {
  return matchIds.map((id) => ({
    matchId: id,
    result: 'Home',
    homeScore: 1,
    awayScore: 0,
    safeBet: 'Home',
    firstGoal: 'Home',
    possession: 'Home',
    wildPredictionCategory: 'None',
    wildPredictionValue: 0,
    isAutofilled: false,
    isPostDeadlineEdited: false,
    postDeadlinePenalty: 0
  }));
}

describe('Single Deadline, Post-Deadline Penalties & Per-Match Masking', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Scoring engine applies penalty AFTER Captain, Double, Triple, and Super Bonus multipliers', () => {
    const [m1Id, m2Id] = makeIds(2);
    const matchweekDoc = {
      matches: [
        {
          _id: m1Id,
          homeTeam: 'Arsenal',
          awayTeam: 'Chelsea',
          actualResults: {
            homeScore: 2,
            awayScore: 1,
            result: 'Home',
            firstGoal: 'Home',
            possession: 'Home',
            yellowCards: 4,
            offsides: 2,
            corners: 8,
            shots: 20
          }
        },
        {
          _id: m2Id,
          homeTeam: 'Liverpool',
          awayTeam: 'Everton',
          actualResults: {
            homeScore: 1,
            awayScore: 0,
            result: 'Home',
            firstGoal: 'Home',
            possession: 'Home',
            yellowCards: 3,
            offsides: 1,
            corners: 6,
            shots: 15
          }
        }
      ]
    };

    // Match 1: Result(100) + Scoreline(20: away goal 1==1) + FirstGoal(50? let's set dist to get exact 170)
    // With 2 players: if only user1 picked Home for Result -> 100 pts, Scoreline exact 2-1 -> 100? Wait:
    // Let's use: Result(50 minority) + Scoreline(100 exact) + FirstGoal(20 majority) = 170!
    const dist = {
      [m1Id.toString()]: {
        result: { Home: 2, Away: 3, Draw: 0 }, // 50 pts for Home
        firstGoal: { Home: 3, Away: 2, 'No goal': 0 }, // 20 pts for Home
        possession: { Home: 0, Away: 5, Equal: 0 } // 0 pts for Home
      },
      [m2Id.toString()]: {
        result: { Home: 2, Away: 3, Draw: 0 }, // 50 pts
        firstGoal: { Home: 3, Away: 2, 'No goal': 0 }, // 20 pts
        possession: { Home: 2, Away: 3, Equal: 0 } // 50 pts
      }
    };

    // Case A: Non-captained match with 170 base and -50 penalty -> 120
    const predNoCaptain = {
      userId: 'user1',
      captainMatchId: m2Id,
      gamble: { active: false, points: 0, matchId: null },
      marketPowerUps: [],
      predictions: [
        {
          matchId: m1Id,
          result: 'Home',
          homeScore: 2,
          awayScore: 1,
          safeBet: 'Home',
          firstGoal: 'Home',
          possession: 'Home',
          wildPredictionCategory: 'None',
          wildPredictionValue: 0,
          isPostDeadlineEdited: true,
          postDeadlinePenalty: 50
        }
      ]
    };
    const resNoCap = scoreUserPrediction(predNoCaptain, matchweekDoc, dist, 5);
    expect(resNoCap.matchResults[0].points.total).toBe(120);

    // Case B: Captained match with 170 base and -50 penalty -> 170 * 2 - 50 = 290
    const predWithCaptain = {
      ...predNoCaptain,
      captainMatchId: m1Id
    };
    const resWithCap = scoreUserPrediction(predWithCaptain, matchweekDoc, dist, 5);
    expect(resWithCap.matchResults[0].points.total).toBe(290);

    // Case C: Double (2x) + Super Bonus (1.5x, all 5 categories correct) with -25 penalty:
    // Result(50) + Scoreline(100) + FirstGoal(20) + Possession(50) + Wild(100) + ConsistencyBonus(50) = 370
    // 370 * 2 (Double) * 1.5 (Super Bonus) - 25 = 1110 - 25 = 1085
    const predSuper = {
      userId: 'user1',
      captainMatchId: m1Id,
      gamble: { active: false, points: 0, matchId: null },
      marketPowerUps: [{ matchId: m2Id, type: 'Double' }],
      predictions: [
        {
          matchId: m2Id,
          result: 'Home',
          homeScore: 1,
          awayScore: 0,
          safeBet: 'Home',
          firstGoal: 'Home',
          possession: 'Home',
          wildPredictionCategory: 'Yellow Cards',
          wildPredictionValue: 3,
          isPostDeadlineEdited: true,
          postDeadlinePenalty: 25
        }
      ]
    };
    const resSuper = scoreUserPrediction(predSuper, matchweekDoc, dist, 5);
    expect(resSuper.matchResults[0].points.total).toBe(1085);
  });

  test('Post-deadline submit charges -50, -75, -100, -125 for 1-4 changed upcoming matches and blocks kicked-off/strategic edits', async () => {
    const app = createApp();
    const matchIds = makeIds(5);
    const now = Date.now();
    const matchweek = {
      _id: 'mw1',
      deadline: new Date(now - 60 * 60 * 1000),
      matches: [
        { _id: matchIds[0], homeTeam: 'A', awayTeam: 'B', kickoffTime: new Date(now - 60 * 60 * 1000) },
        { _id: matchIds[1], homeTeam: 'C', awayTeam: 'D', kickoffTime: new Date(now + 60 * 60 * 1000) },
        { _id: matchIds[2], homeTeam: 'E', awayTeam: 'F', kickoffTime: new Date(now + 2 * 60 * 60 * 1000) },
        { _id: matchIds[3], homeTeam: 'G', awayTeam: 'H', kickoffTime: new Date(now + 3 * 60 * 60 * 1000) },
        { _id: matchIds[4], homeTeam: 'I', awayTeam: 'J', kickoffTime: new Date(now + 4 * 60 * 60 * 1000) }
      ]
    };
    const group = { _id: 'grp1', members: ['user1'] };
    const savedDoc = {
      _id: 'pred1',
      groupId: 'grp1',
      userId: 'user1',
      matchweekId: 'mw1',
      isSubmitted: true,
      isAutofilled: false,
      captainMatchId: matchIds[0],
      gamble: { active: false, points: 0, matchId: null },
      marketPowerUps: [],
      predictions: makeBasePredictions(matchIds),
      postDeadlineEditedCount: 0,
      postDeadlinePenaltyTotal: 0,
      save: jest.fn().mockResolvedValue(true)
    };

    mockMatchweekFindById.mockResolvedValue(matchweek);
    mockGroupFindById.mockResolvedValue(group);
    mockPredictionFindOne.mockResolvedValue(savedDoc);

    // 1. Changing already kicked-off Match 1 fails with 400
    const badKickedOff = makeBasePredictions(matchIds);
    badKickedOff[0].result = 'Away';
    const res1 = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: badKickedOff, captainMatchId: matchIds[0], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(res1.status).toBe(400);

    // 2. Moving Captain off kicked-off Match 1 fails with 400
    const resCap = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: makeBasePredictions(matchIds), captainMatchId: matchIds[1], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(resCap.status).toBe(400);

    // 3. Changing 1 upcoming match (#2) -> -50 penalty
    const edit1 = makeBasePredictions(matchIds);
    edit1[1].homeScore = 2;
    const resEdit1 = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: edit1, captainMatchId: matchIds[0], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(resEdit1.status).toBe(200);
    expect(resEdit1.body.prediction.postDeadlineEditedCount).toBe(1);
    expect(resEdit1.body.prediction.postDeadlinePenaltyTotal).toBe(50);
    expect(resEdit1.body.prediction.predictions[1].postDeadlinePenalty).toBe(50);

    // 4. Re-editing the same match (#2) again does NOT increase penalty
    const edit1Again = JSON.parse(JSON.stringify(savedDoc.predictions));
    edit1Again[1].homeScore = 3;
    const resEdit1Again = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: edit1Again, captainMatchId: matchIds[0], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(resEdit1Again.status).toBe(200);
    expect(resEdit1Again.body.prediction.postDeadlinePenaltyTotal).toBe(50);

    // 5. Editing a 2nd match (#3) -> -75 total (50 on #2, 25 on #3)
    const edit2 = JSON.parse(JSON.stringify(savedDoc.predictions));
    edit2[2].result = 'Draw';
    const resEdit2 = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: edit2, captainMatchId: matchIds[0], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(resEdit2.status).toBe(200);
    expect(resEdit2.body.prediction.postDeadlineEditedCount).toBe(2);
    expect(resEdit2.body.prediction.postDeadlinePenaltyTotal).toBe(75);
    expect(resEdit2.body.prediction.predictions[1].postDeadlinePenalty).toBe(50);
    expect(resEdit2.body.prediction.predictions[2].postDeadlinePenalty).toBe(25);

    // 6. Editing matches #4 and #5 -> 3 -> -100, 4 -> -125
    const edit4 = JSON.parse(JSON.stringify(savedDoc.predictions));
    edit4[3].result = 'Away';
    edit4[4].firstGoal = 'Away';
    const resEdit4 = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({ groupId: 'grp1', predictions: edit4, captainMatchId: matchIds[0], gamble: savedDoc.gamble, marketPowerUps: [] });
    expect(resEdit4.status).toBe(200);
    expect(resEdit4.body.prediction.postDeadlineEditedCount).toBe(4);
    expect(resEdit4.body.prediction.postDeadlinePenaltyTotal).toBe(125);
  });

  test('Shifting Captain, Gamble, and Power-Ups between upcoming matches marks both matches as modified and blocks locked/deactivation changes', async () => {
    const app = createApp();
    const matchIds = makeIds(5);
    const now = Date.now();
    const matchweek = {
      _id: 'mw1',
      deadline: new Date(now - 60 * 60 * 1000),
      matches: [
        { _id: matchIds[0], homeTeam: 'A', awayTeam: 'B', kickoffTime: new Date(now - 60 * 60 * 1000) },
        { _id: matchIds[1], homeTeam: 'C', awayTeam: 'D', kickoffTime: new Date(now + 60 * 60 * 1000) },
        { _id: matchIds[2], homeTeam: 'E', awayTeam: 'F', kickoffTime: new Date(now + 2 * 60 * 60 * 1000) },
        { _id: matchIds[3], homeTeam: 'G', awayTeam: 'H', kickoffTime: new Date(now + 3 * 60 * 60 * 1000) },
        { _id: matchIds[4], homeTeam: 'I', awayTeam: 'J', kickoffTime: new Date(now + 4 * 60 * 60 * 1000) }
      ]
    };
    const group = { _id: 'grp1', members: ['user1'] };
    const savedDoc = {
      _id: 'pred1',
      groupId: 'grp1',
      userId: 'user1',
      matchweekId: 'mw1',
      isSubmitted: true,
      isAutofilled: false,
      captainMatchId: matchIds[1],
      gamble: { active: true, points: 100, matchId: matchIds[2] },
      marketPowerUps: [
        { matchId: matchIds[0], type: 'Shield', category: null },
        { matchId: matchIds[1], type: 'Double', category: null },
        { matchId: matchIds[2], type: 'Bomb', category: 'Scoreline' }
      ],
      predictions: makeBasePredictions(matchIds),
      postDeadlineEditedCount: 0,
      postDeadlinePenaltyTotal: 0,
      save: jest.fn().mockResolvedValue(true)
    };

    mockMatchweekFindById.mockResolvedValue(matchweek);
    mockGroupFindById.mockResolvedValue(group);
    mockPredictionFindOne.mockResolvedValue(savedDoc);

    // 1. Modifying Gamble points fails with 400
    const resBadGamblePts = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: savedDoc.predictions,
        captainMatchId: matchIds[1],
        gamble: { active: true, points: 200, matchId: matchIds[2] },
        marketPowerUps: savedDoc.marketPowerUps
      });
    expect(resBadGamblePts.status).toBe(400);

    // 2. Deactivating a power-up fails with 400
    const resDeactivatePU = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: savedDoc.predictions,
        captainMatchId: matchIds[1],
        gamble: savedDoc.gamble,
        marketPowerUps: savedDoc.marketPowerUps.slice(0, 2)
      });
    expect(resDeactivatePU.status).toBe(400);

    // 3. Moving Shield off kicked-off Match 1 fails with 400
    const movedLockedPU = [
      { matchId: matchIds[3], type: 'Shield', category: null },
      { matchId: matchIds[1], type: 'Double', category: null },
      { matchId: matchIds[2], type: 'Bomb', category: 'Scoreline' }
    ];
    const resMovedLocked = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: savedDoc.predictions,
        captainMatchId: matchIds[1],
        gamble: savedDoc.gamble,
        marketPowerUps: movedLockedPU
      });
    expect(resMovedLocked.status).toBe(400);

    // 4. Shifting Captain from Match 2 -> Match 4 (without changing prediction values) marks both Match 2 & Match 4 -> -75!
    const resShiftCap = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: JSON.parse(JSON.stringify(savedDoc.predictions)),
        captainMatchId: matchIds[3],
        gamble: savedDoc.gamble,
        marketPowerUps: savedDoc.marketPowerUps
      });
    expect(resShiftCap.status).toBe(200);
    expect(resShiftCap.body.prediction.captainMatchId.toString()).toBe(matchIds[3].toString());
    expect(resShiftCap.body.prediction.postDeadlineEditedCount).toBe(2);
    expect(resShiftCap.body.prediction.postDeadlinePenaltyTotal).toBe(75);
    expect(resShiftCap.body.prediction.predictions[1].isPostDeadlineEdited).toBe(true);
    expect(resShiftCap.body.prediction.predictions[3].isPostDeadlineEdited).toBe(true);

    // 5. Shifting Gamble (Match 3 -> Match 5) & Double (Match 2 -> Match 4) marks Match 3 & Match 5 too (Match 2 & 4 already edited -> 4 matches total = -125!)
    const shiftedPUs = [
      { matchId: matchIds[0], type: 'Shield', category: null },
      { matchId: matchIds[3], type: 'Double', category: null },
      { matchId: matchIds[2], type: 'Bomb', category: 'Scoreline' }
    ];
    const resShiftGambleAndPU = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: JSON.parse(JSON.stringify(savedDoc.predictions)),
        captainMatchId: matchIds[3],
        gamble: { active: true, points: 100, matchId: matchIds[4] },
        marketPowerUps: shiftedPUs
      });
    expect(resShiftGambleAndPU.status).toBe(200);
    expect(resShiftGambleAndPU.body.prediction.gamble.matchId.toString()).toBe(matchIds[4].toString());
    expect(resShiftGambleAndPU.body.prediction.postDeadlineEditedCount).toBe(4);
    expect(resShiftGambleAndPU.body.prediction.postDeadlinePenaltyTotal).toBe(125);
  });

  test('New Power-Up can be activated on an upcoming match after Main Deadline (deducting BP and marking that match)', async () => {
    const app = createApp();
    const matchIds = makeIds(5);
    const now = Date.now();
    const matchweek = {
      _id: 'mw1',
      deadline: new Date(now - 60 * 60 * 1000),
      matches: [
        { _id: matchIds[0], homeTeam: 'A', awayTeam: 'B', kickoffTime: new Date(now - 60 * 60 * 1000) },
        { _id: matchIds[1], homeTeam: 'C', awayTeam: 'D', kickoffTime: new Date(now + 60 * 60 * 1000) },
        { _id: matchIds[2], homeTeam: 'E', awayTeam: 'F', kickoffTime: new Date(now + 2 * 60 * 60 * 1000) },
        { _id: matchIds[3], homeTeam: 'G', awayTeam: 'H', kickoffTime: new Date(now + 3 * 60 * 60 * 1000) },
        { _id: matchIds[4], homeTeam: 'I', awayTeam: 'J', kickoffTime: new Date(now + 4 * 60 * 60 * 1000) }
      ]
    };
    const group = { _id: 'grp1', members: ['user1'] };
    const savedDoc = {
      _id: 'pred1',
      groupId: 'grp1',
      userId: 'user1',
      matchweekId: 'mw1',
      isSubmitted: true,
      isAutofilled: false,
      captainMatchId: matchIds[0],
      gamble: { active: false, points: 0, matchId: null },
      marketPowerUps: [],
      predictions: makeBasePredictions(matchIds),
      postDeadlineEditedCount: 0,
      postDeadlinePenaltyTotal: 0,
      save: jest.fn().mockResolvedValue(true)
    };
    const standing = {
      battlePoints: 6,
      save: jest.fn().mockResolvedValue(true)
    };

    mockMatchweekFindById.mockResolvedValue(matchweek);
    mockGroupFindById.mockResolvedValue(group);
    mockPredictionFindOne.mockResolvedValue(savedDoc);
    mockStandingFindOne.mockResolvedValue(standing);

    // 1. Activating Triple (10 BP) with only 6 BP fails with 400
    const resTooExpensive = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: savedDoc.predictions,
        captainMatchId: matchIds[0],
        gamble: savedDoc.gamble,
        marketPowerUps: [{ matchId: matchIds[1], type: 'Triple' }]
      });
    expect(resTooExpensive.status).toBe(400);

    // 2. Activating Double (5 BP) on kicked-off Match 1 fails with 400
    const resKickedOffPU = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: savedDoc.predictions,
        captainMatchId: matchIds[0],
        gamble: savedDoc.gamble,
        marketPowerUps: [{ matchId: matchIds[0], type: 'Double' }]
      });
    expect(resKickedOffPU.status).toBe(400);

    // 3. Activating Double (5 BP) on upcoming Match 2 succeeds, deducts 5 BP, marks 1 match (-50)
    const resActivateNew = await request(app)
      .post('/api/predictions/submit/mw1')
      .send({
        groupId: 'grp1',
        predictions: JSON.parse(JSON.stringify(savedDoc.predictions)),
        captainMatchId: matchIds[0],
        gamble: savedDoc.gamble,
        marketPowerUps: [{ matchId: matchIds[1], type: 'Double' }]
      });
    expect(resActivateNew.status).toBe(200);
    expect(standing.battlePoints).toBe(1);
    expect(resActivateNew.body.prediction.marketPowerUps).toHaveLength(1);
    expect(resActivateNew.body.prediction.postDeadlineEditedCount).toBe(1);
    expect(resActivateNew.body.prediction.postDeadlinePenaltyTotal).toBe(50);
  });

  test('GET /matchweek/:matchweekId masks every pre-kickoff match for other users and reveals kicked-off matches', async () => {
    const app = createApp();
    const matchIds = makeIds(5);
    const now = Date.now();
    const matchweek = {
      _id: 'mw1',
      status: 'completed',
      deadline: new Date(now - 60 * 60 * 1000),
      matches: [
        { _id: matchIds[0], homeTeam: 'A', awayTeam: 'B', kickoffTime: new Date(now - 60 * 60 * 1000) },
        { _id: matchIds[1], homeTeam: 'C', awayTeam: 'D', kickoffTime: new Date(now - 10 * 60 * 1000) },
        { _id: matchIds[2], homeTeam: 'E', awayTeam: 'F', kickoffTime: new Date(now + 60 * 60 * 1000) },
        { _id: matchIds[3], homeTeam: 'G', awayTeam: 'H', kickoffTime: new Date(now + 2 * 60 * 60 * 1000) },
        { _id: matchIds[4], homeTeam: 'I', awayTeam: 'J', kickoffTime: new Date(now + 3 * 60 * 60 * 1000) }
      ]
    };
    const group = { _id: 'grp1', members: ['user1', 'user2'], adminId: 'user1' };

    const user1Doc = {
      _id: 'p1',
      userId: { _id: 'user1', username: 'alice' },
      isSubmitted: true,
      isAutofilled: false,
      captainMatchId: matchIds[3],
      gamble: { active: true, points: 50, matchId: matchIds[2] },
      marketPowerUps: [{ matchId: matchIds[4], type: 'Double' }],
      predictions: makeBasePredictions(matchIds)
    };
    const user2Doc = {
      _id: 'p2',
      userId: { _id: 'user2', username: 'bob' },
      isSubmitted: true,
      isAutofilled: false,
      captainMatchId: matchIds[3],
      gamble: { active: true, points: 100, matchId: matchIds[2] },
      marketPowerUps: [
        { matchId: matchIds[0], type: 'Double' },
        { matchId: matchIds[4], type: 'Triple' }
      ],
      predictions: makeBasePredictions(matchIds)
    };

    mockMatchweekFindById.mockResolvedValue(matchweek);
    mockGroupFindById.mockResolvedValue(group);
    mockPredictionFind.mockReturnValue({
      populate: jest.fn().mockResolvedValue([user1Doc, user2Doc])
    });

    const res = await request(app)
      .get('/api/predictions/matchweek/mw1?groupId=grp1')
      .set('x-test-user-id', 'user1');

    expect(res.status).toBe(200);
    expect(res.body.deadlinePassed).toBe(true);
    expect(res.body.lockedMatchIds).toEqual([
      matchIds[2].toString(),
      matchIds[3].toString(),
      matchIds[4].toString()
    ]);

    const alice = res.body.predictions.find(p => p.userId._id === 'user1');
    const bob = res.body.predictions.find(p => p.userId._id === 'user2');

    // Requesting user sees all of their own predictions unmasked
    expect(alice.predictions[2].result).toBe('Home');
    expect(alice.captainMatchId).toBe(matchIds[3].toString());

    // Other user's kicked-off matches (#1, #2) are visible
    expect(bob.predictions[0].result).toBe('Home');
    expect(bob.predictions[1].result).toBe('Home');

    // Other user's un-kicked-off matches (#3, #4, #5) are masked
    expect(bob.predictions[2].result).toBe('Locked');
    expect(bob.predictions[2].isLockedWindow).toBe(true);
    expect(bob.predictions[3].result).toBe('Locked');
    expect(bob.predictions[4].result).toBe('Locked');
    expect(bob.captainMatchId).toBeNull();
    expect(bob.gamble.active).toBe(false);
    expect(bob.marketPowerUps).toHaveLength(1);
    expect(bob.marketPowerUps[0].matchId.toString()).toBe(matchIds[0].toString());
  });
});
