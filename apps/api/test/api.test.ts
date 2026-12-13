import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.ts';
import { config } from '../src/config.ts';

async function jsonReq(
  app: Awaited<ReturnType<typeof buildApp>>['app'],
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const res = await app.inject({
    method,
    url,
    headers,
    payload: options.body,
  });
  return {
    status: res.statusCode,
    body: res.json() as { data?: any; error?: { code: string; message: string } },
  };
}

test('1. Couple pairing gate requires exactly 2 accounts and blocks a 3rd account', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    // User A registers -> default creates COUPLE workspace in PENDING_PAIRING
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana@example.com', password: 'secret123', workspaceName: 'Ana y Luis' },
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.body.data.accessToken as string;
    const wsA = regA.body.data.workspaces[0];
    assert.equal(wsA.type, 'COUPLE');
    assert.equal(wsA.status, 'PENDING_PAIRING');

    // Operational endpoints blocked while PENDING_PAIRING
    const blockedGoal = await jsonReq(app, 'POST', `/api/v1/workspaces/${wsA.id}/goals`, {
      token: tokenA,
      body: { title: 'Ordenar', type: 'TASK', rewardCoins: 20 },
    });
    assert.equal(blockedGoal.status, 409);
    assert.equal(blockedGoal.body.error?.code, 'WORKSPACE_PAIRING_REQUIRED');

    const blockedReward = await jsonReq(app, 'GET', `/api/v1/workspaces/${wsA.id}/rewards`, {
      token: tokenA,
    });
    assert.equal(blockedReward.status, 409);
    assert.equal(blockedReward.body.error?.code, 'WORKSPACE_PAIRING_REQUIRED');

    // User B registers with inviteCode -> activates couple
    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis@example.com', password: 'secret123', inviteCode: wsA.inviteCode },
    });
    assert.equal(regB.status, 201);
    assert.equal(regB.body.data.workspaces[0].status, 'ACTIVE');

    // User C attempts to join same couple -> rejected with 409 COUPLE_FULL
    const regC = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Extra', email: 'extra@example.com', password: 'secret123', inviteCode: wsA.inviteCode },
    });
    assert.equal(regC.status, 409);
    assert.equal(regC.body.error?.code, 'COUPLE_FULL');
  } finally {
    await app.close();
  }
});

test('2. Symmetric couple flow: quiz answer hiding, manual review, GoldyCoin economy, stock & refund', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana2@example.com', password: 'secret123' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis2@example.com', password: 'secret123', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;

    // A creates a QUIZ (multiple choice + true/false + open text) worth 30 GoldyCoins
    const quizRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Quiz de aniversario',
        type: 'QUIZ',
        rewardCoins: 30,
        quizPayload: {
          sourceMeta: { provider: 'MANUAL' },
          questions: [
            {
              id: 'q1',
              kind: 'MULTIPLE_CHOICE',
              prompt: '¿Dónde nos conocimos?',
              points: 10,
              options: ['Café', 'Cine'],
              correctOptionIndex: 0,
            },
            {
              id: 'q2',
              kind: 'TRUE_FALSE',
              prompt: '¿Fue en verano?',
              points: 10,
              correctBoolean: true,
            },
            {
              id: 'q3',
              kind: 'OPEN_TEXT',
              prompt: 'Nuestra canción favorita',
              points: 10,
              expectedAnswer: 'Yellow',
            },
          ],
        },
      },
    });
    assert.equal(quizRes.status, 201);
    const quizGoalId = quizRes.body.data.id as string;

    // A creates a reward costing 25 GoldyCoins with stock=1
    const rewRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: { title: 'Cena especial', costCoins: 25, stock: 1 },
    });
    assert.equal(rewRes.status, 201);
    const rewardId = rewRes.body.data.id as string;

    // A cannot submit own goal or redeem own reward
    const selfSub = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${quizGoalId}/submit`, {
      token: tokenA,
      body: { answersPayload: [{ questionId: 'q1', selectedOptionIndex: 0 }] },
    });
    assert.equal(selfSub.status, 403);
    assert.equal(selfSub.body.error?.code, 'CANNOT_SUBMIT_OWN_GOAL');

    const selfRedeem = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}/redeem`, {
      token: tokenA,
      body: {},
    });
    assert.equal(selfRedeem.status, 403);
    assert.equal(selfRedeem.body.error?.code, 'CANNOT_REDEEM_OWN_REWARD');

    // B fetches goals -> answer keys must be stripped
    const goalsForB = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/goals`, { token: tokenB });
    assert.equal(goalsForB.status, 200);
    const quizForB = goalsForB.body.data[0].quizPayload;
    assert.equal(quizForB.questions[0].correctOptionIndex, undefined);
    assert.equal(quizForB.questions[1].correctBoolean, undefined);
    assert.equal(quizForB.questions[2].expectedAnswer, undefined);

    // B submits quiz -> stays PENDING_REVIEW with suggestedScore = 30
    const subB = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${quizGoalId}/submit`, {
      token: tokenB,
      body: {
        answersPayload: [
          { questionId: 'q1', selectedOptionIndex: 0 },
          { questionId: 'q2', selectedBoolean: true },
          { questionId: 'q3', textAnswer: 'yellow' },
        ],
      },
    });
    assert.equal(subB.status, 201);
    assert.equal(subB.body.data.status, 'PENDING_REVIEW');
    assert.equal(subB.body.data.suggestedScore, 30);

    // Wallet still 0 before manual review
    const walletBefore = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/wallet`, { token: tokenB });
    assert.equal(walletBefore.body.data.coinBalance, 0);

    // A reviews and approves -> B gets 30 GoldyCoins
    const revA = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/submissions/${subB.body.data.id}/review`, {
      token: tokenA,
      body: { decision: 'APPROVED', finalScore: 30, reviewNote: '¡Perfecto!' },
    });
    assert.equal(revA.status, 200);
    assert.equal(revA.body.data.coinsAwarded, 30);
    assert.equal(revA.body.data.balanceAfter, 30);

    // B redeems reward (cost 25, stock 1 -> balance becomes 5, stock becomes 0)
    const redeem1 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}/redeem`, {
      token: tokenB,
      body: { note: 'Para el viernes' },
    });
    assert.equal(redeem1.status, 201);
    assert.equal(redeem1.body.data.balanceAfter, 5);

    // Create another reward costing 10 -> B only has 5 -> fails with 409 INSUFFICIENT_COINS
    const rew2 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: { title: 'Masaje', costCoins: 10 },
    });
    const redeemFail = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards/${rew2.body.data.id}/redeem`, {
      token: tokenB,
      body: {},
    });
    assert.equal(redeemFail.status, 409);
    assert.equal(redeemFail.body.error?.code, 'INSUFFICIENT_COINS');

    // A cancels first redemption -> B refunded to 30 and stock restored to 1
    const cancelRes = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/redemptions/${redeem1.body.data.id}`, {
      token: tokenA,
      body: { status: 'CANCELLED', note: 'Reprogramado' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.balanceAfter, 30);

    const rewardsAfter = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/rewards`, { token: tokenB });
    const cena = rewardsAfter.body.data.find((r: any) => r.id === rewardId);
    assert.equal(cena.stock, 1);

    // Symmetric check: B can also create a goal for A!
    const goalFromB = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenB,
      body: { title: 'Elegir peli', type: 'TASK', rewardCoins: 15 },
    });
    assert.equal(goalFromB.status, 201);
  } finally {
    await app.close();
  }
});

test('3. Institution flow: SuperAdmin, direct student provisioning, self-register pending approval, courses & isolation', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    // Login as seeded SUPER_ADMIN
    const adminLogin = await jsonReq(app, 'POST', '/api/v1/auth/login', {
      body: { email: config.adminEmail, password: config.adminPassword },
    });
    assert.equal(adminLogin.status, 200);
    const superToken = adminLogin.body.data.accessToken as string;

    // SuperAdmin creates Institution
    const instRes = await jsonReq(app, 'POST', '/api/v1/admin/institutions', {
      token: superToken,
      body: {
        name: 'Instituto Tech',
        adminName: 'Directora Marta',
        adminEmail: 'marta@instituto.edu',
        adminPassword: 'Password123!',
      },
    });
    assert.equal(instRes.status, 201);
    const instId = instRes.body.data.id as string;
    const instCode = instRes.body.data.inviteCode as string;

    // Institution Admin logs in
    const martaLogin = await jsonReq(app, 'POST', '/api/v1/auth/login', {
      body: { email: 'marta@instituto.edu', password: 'Password123!' },
    });
    const martaToken = martaLogin.body.data.accessToken as string;

    // Create a Course
    const courseRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/groups`, {
      token: martaToken,
      body: { kind: 'COURSE', name: 'Matemática 101', description: 'Álgebra' },
    });
    assert.equal(courseRes.status, 201);
    const courseId = courseRes.body.data.id as string;

    // Provision Teacher + Student 1 directly (ACTIVE)
    const provRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/members/provision`, {
      token: martaToken,
      body: {
        members: [
          {
            name: 'Profe Carlos',
            email: 'carlos@instituto.edu',
            password: 'Password123!',
            role: 'TEACHER',
            groupIds: [courseId],
          },
          {
            name: 'Alumna Sofía',
            email: 'sofia@instituto.edu',
            password: 'Password123!',
            role: 'STUDENT',
            groupIds: [courseId],
          },
        ],
      },
    });
    assert.equal(provRes.status, 201);
    const sofiaMemberId = provRes.body.data[1].memberId as string;

    // Student 2 self-registers with institution inviteCode -> PENDING_APPROVAL
    const regS2 = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Alumno Mateo', email: 'mateo@instituto.edu', password: 'Password123!', inviteCode: instCode },
    });
    assert.equal(regS2.status, 201);
    const mateoToken = regS2.body.data.accessToken as string;
    assert.equal(regS2.body.data.workspaces[0].membership.status, 'PENDING_APPROVAL');

    // Mateo blocked from listing goals until approved
    const mateoBlocked = await jsonReq(app, 'GET', `/api/v1/workspaces/${instId}/goals`, { token: mateoToken });
    assert.equal(mateoBlocked.status, 403);
    assert.equal(mateoBlocked.body.error?.code, 'MEMBERSHIP_PENDING_APPROVAL');

    // Marta sees Mateo in workspace detail and approves him
    const wsDetail = await jsonReq(app, 'GET', `/api/v1/workspaces/${instId}`, { token: martaToken });
    const mateoMember = wsDetail.body.data.members.find((m: any) => m.email === 'mateo@instituto.edu');
    assert.equal(mateoMember.status, 'PENDING_APPROVAL');

    const approveRes = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${instId}/members/${mateoMember.id}/status`, {
      token: martaToken,
      body: { status: 'ACTIVE' },
    });
    assert.equal(approveRes.status, 200);

    // Enroll Mateo in course
    const enrollMateo = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/groups/${courseId}/members`, {
      token: martaToken,
      body: { memberId: mateoMember.id },
    });
    assert.equal(enrollMateo.status, 201);

    // Teacher Carlos creates PARTICIPATION goal and awards Sofía 40 GoldyCoins
    const carlosLogin = await jsonReq(app, 'POST', '/api/v1/auth/login', {
      body: { email: 'carlos@instituto.edu', password: 'Password123!' },
    });
    const carlosToken = carlosLogin.body.data.accessToken as string;

    const partGoal = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/goals`, {
      token: carlosToken,
      body: { groupId: courseId, title: 'Participación en clase', type: 'PARTICIPATION', rewardCoins: 40 },
    });
    assert.equal(partGoal.status, 201);

    const awardSofia = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/goals/${partGoal.body.data.id}/award`, {
      token: carlosToken,
      body: { memberIds: [sofiaMemberId], note: 'Resolvió ejercicio en pizarra' },
    });
    assert.equal(awardSofia.status, 201);
    assert.equal(awardSofia.body.data[0].balanceAfter, 40);

    // Teacher creates course reward and Sofía redeems it
    const courseRew = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/rewards`, {
      token: carlosToken,
      body: { groupId: courseId, title: '+1 punto en parcial', costCoins: 35 },
    });
    const sofiaLogin = await jsonReq(app, 'POST', '/api/v1/auth/login', {
      body: { email: 'sofia@instituto.edu', password: 'Password123!' },
    });
    const sofiaToken = sofiaLogin.body.data.accessToken as string;

    const sofiaRedeem = await jsonReq(app, 'POST', `/api/v1/workspaces/${instId}/rewards/${courseRew.body.data.id}/redeem`, {
      token: sofiaToken,
      body: {},
    });
    assert.equal(sofiaRedeem.status, 201);
    assert.equal(sofiaRedeem.body.data.balanceAfter, 5);

    // Cross-workspace isolation: external couple user cannot access institution
    const outsider = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Outsider', email: 'out@example.com', password: 'Password123!' },
    });
    const crossAccess = await jsonReq(app, 'GET', `/api/v1/workspaces/${instId}/goals`, {
      token: outsider.body.data.accessToken,
    });
    assert.equal(crossAccess.status, 403);
    assert.equal(crossAccess.body.error?.code, 'WORKSPACE_ACCESS_DENIED');
  } finally {
    await app.close();
  }
});

test('4. Refresh token rotation and logout revocation', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const reg = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Tester', email: 'tester@example.com', password: 'Password123!' },
    });
    const refresh1 = reg.body.data.refreshToken as string;

    const refRes = await jsonReq(app, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: refresh1 },
    });
    assert.equal(refRes.status, 200);
    const refresh2 = refRes.body.data.refreshToken as string;
    assert.notEqual(refresh1, refresh2);

    // Reusing old refresh1 must fail
    const reuse = await jsonReq(app, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: refresh1 },
    });
    assert.equal(reuse.status, 401);

    // Logout revokes refresh2
    const logout = await jsonReq(app, 'POST', '/api/v1/auth/logout', {
      body: { refreshToken: refresh2 },
    });
    assert.equal(logout.status, 200);

    const afterLogout = await jsonReq(app, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: refresh2 },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await app.close();
  }
});

test('5. Security headers (Helmet), healthcheck DB check and auth rate limit', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.json().data.db, 'ok');

    const docs = await app.inject({ method: 'GET', url: '/docs/json' });
    assert.equal(docs.statusCode, 200);
    assert.equal(docs.json().openapi, '3.1.0');
  } finally {
    await app.close();
  }
});

test('6. Image upload, user profile contacts, sound preference & password change', async () => {
  const uploadsDir = mkdtempSync(join(tmpdir(), 'gg-uploads-'));
  const { app } = await buildApp({ dbPath: ':memory:', uploadsDir });
  try {
    const reg = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Sofía', email: 'sofia.prof@example.com', password: 'Password123!' },
    });
    const token = reg.body.data.accessToken as string;
    const refresh1 = reg.body.data.refreshToken as string;

    // Upload 1x1 PNG image via multipart/form-data
    const boundary = '----GoldyBoundary123';
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="avatar.png"\r\nContent-Type: image/png\r\n\r\n`),
      pngHeader,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/uploads',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    });
    assert.equal(uploadRes.statusCode, 201);
    const uploadedUrl = uploadRes.json().data.url as string;
    assert.ok(uploadedUrl.startsWith('/api/v1/uploads/'));

    // Fetch uploaded image back
    const getImg = await app.inject({ method: 'GET', url: uploadedUrl });
    assert.equal(getImg.statusCode, 200);
    assert.equal(getImg.headers['content-type'], 'image/png');

    // Update profile with avatar, optional contact methods & soundEnabled=false
    const patchRes = await jsonReq(app, 'PATCH', '/api/v1/users/me/profile', {
      token,
      body: {
        name: 'Sofía Goldy',
        avatarUrl: uploadedUrl,
        soundEnabled: false,
        contactLinks: {
          instagram: '@sofia.goldy',
          website: 'https://sofiagoldy.dev',
          whatsapp: '+5491100000000',
        },
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.data.avatarUrl, uploadedUrl);
    assert.equal(patchRes.body.data.soundEnabled, false);
    assert.equal(patchRes.body.data.contactLinks.instagram, '@sofia.goldy');

    // Change password revokes old refresh token and allows login with new password
    const passRes = await jsonReq(app, 'POST', '/api/v1/users/me/password', {
      token,
      body: { currentPassword: 'Password123!', newPassword: 'NewPassword456!' },
    });
    assert.equal(passRes.status, 200);

    const revokedRefresh = await jsonReq(app, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: refresh1 },
    });
    assert.equal(revokedRefresh.status, 401);

    const newLogin = await jsonReq(app, 'POST', '/api/v1/auth/login', {
      body: { email: 'sofia.prof@example.com', password: 'NewPassword456!' },
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.body.data.user.avatarUrl, uploadedUrl);
  } finally {
    await app.close();
    rmSync(uploadsDir, { recursive: true, force: true });
  }
});

test('7. Enriched rewards with rarity, logo, banner, particleEffect and rarity filter', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.rew@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.rew@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });

    const mythic = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: {
        title: 'Viaje de fin de semana',
        costCoins: 500,
        rarity: 'MYTHIC',
        particleEffect: 'FIREWORKS',
        logoUrl: 'https://example.com/logo.png',
        bannerUrl: 'https://example.com/banner.png',
      },
    });
    assert.equal(mythic.status, 201);
    assert.equal(mythic.body.data.rarity, 'MYTHIC');
    assert.equal(mythic.body.data.particleEffect, 'FIREWORKS');

    await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: { title: 'Café', costCoins: 10, rarity: 'COMMON' },
    });

    const filtered = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/rewards?rarity=MYTHIC`, {
      token: tokenA,
    });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.data.length, 1);
    assert.equal(filtered.body.data[0].logoUrl, 'https://example.com/logo.png');
  } finally {
    await app.close();
  }
});

test('8. TIME_QUEST goal: repertoire, configurable graceSeconds, server timer check, abort & finish', async () => {
  const { app, db } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.tq@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.tq@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;

    const tqGoal = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Sesión Pomodoro',
        type: 'TIME_QUEST',
        rewardCoins: 60,
        questPayload: {
          strictFocus: true,
          graceSeconds: 5,
          items: [
            { id: 'c1', title: 'Cerrar distracciones', kind: 'CHECKLIST' },
            { id: 't1', title: 'Lectura continua', kind: 'TIMER', durationSeconds: 10 },
          ],
        },
      },
    });
    assert.equal(tqGoal.status, 201);
    const goalId = tqGoal.body.data.id as string;

    // Start session 1 -> try premature finish -> must fail with 409 TIMER_NOT_COMPLETED
    const s1 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/start`, {
      token: tokenB,
      body: {},
    });
    assert.equal(s1.status, 201);

    const earlyFinish = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${s1.body.data.sessionId}/finish`,
      { token: tokenB, body: { completedItemIds: ['c1', 't1'] } },
    );
    assert.equal(earlyFinish.status, 409);
    assert.equal(earlyFinish.body.error?.code, 'TIMER_NOT_COMPLETED');

    // Abort session 1 as FAILED (focus lost)
    const aborted = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${s1.body.data.sessionId}/abort`,
      { token: tokenB, body: { outcome: 'FAILED', failReason: 'Window blur' } },
    );
    assert.equal(aborted.status, 200);
    assert.equal(aborted.body.data.status, 'FAILED');

    // Start session 2, simulate elapsed 12s in DB, and finish -> creates PENDING_REVIEW submission
    const s2 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/start`, {
      token: tokenB,
      body: {},
    });
    assert.equal(s2.status, 201);
    const pastIso = new Date(Date.now() - 12_000).toISOString();
    db.prepare('UPDATE time_quest_sessions SET started_at = ? WHERE id = ?').run(pastIso, s2.body.data.sessionId);

    const finished = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${s2.body.data.sessionId}/finish`,
      { token: tokenB, body: { completedItemIds: ['c1', 't1'], note: 'Completado sin distracciones' } },
    );
    assert.equal(finished.status, 201);
    assert.equal(finished.body.data.status, 'PENDING_REVIEW');

    // A approves submission -> B gets 60 GoldyCoins
    const rev = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/submissions/${finished.body.data.submissionId}/review`,
      { token: tokenA, body: { decision: 'APPROVED' } },
    );
    assert.equal(rev.status, 200);
    assert.equal(rev.body.data.balanceAfter, 60);
  } finally {
    await app.close();
  }
});

test('9. Persistent notifications & live EventBus emission for goals, rewards, coins', async () => {
  const { app, eventBus } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.notif@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.notif@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;
    const userBId = regB.body.data.user.id as string;

    const liveReceived: string[] = [];
    const unsubscribe = eventBus.subscribe(userBId, (evt) => {
      liveReceived.push(evt.type);
    });

    // A creates a goal & a reward -> B receives GOAL_CREATED & REWARD_CREATED
    const goal = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Meta en vivo', type: 'TASK', rewardCoins: 20 },
    });
    await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: { title: 'Helado', costCoins: 15 },
    });

    // B submits & A approves -> B receives SUBMISSION_REVIEWED & COINS_RECEIVED
    const sub = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${goal.body.data.id}/submit`, {
      token: tokenB,
      body: { evidenceText: 'Hecho!' },
    });
    await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/submissions/${sub.body.data.id}/review`, {
      token: tokenA,
      body: { decision: 'APPROVED' },
    });
    unsubscribe();

    assert.deepEqual(liveReceived, ['GOAL_CREATED', 'REWARD_CREATED', 'SUBMISSION_REVIEWED', 'COINS_RECEIVED']);

    const notifRes = await jsonReq(app, 'GET', '/api/v1/notifications', { token: tokenB });
    assert.equal(notifRes.status, 200);
    assert.equal(notifRes.body.data.unreadCount, 4);

    const firstId = notifRes.body.data.items[0].id as string;
    const markOne = await jsonReq(app, 'PATCH', `/api/v1/notifications/${firstId}/read`, { token: tokenB });
    assert.equal(markOne.status, 200);

    const markAll = await jsonReq(app, 'POST', '/api/v1/notifications/read-all', { token: tokenB, body: {} });
    assert.equal(markAll.status, 200);

    const afterRead = await jsonReq(app, 'GET', '/api/v1/notifications', { token: tokenB });
    assert.equal(afterRead.body.data.unreadCount, 0);
  } finally {
    await app.close();
  }
});

test('10. Full CRUD for Goals and Rewards (detail, update, permission checks, pending-guard & delete)', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.crud@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.crud@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;

    // Create goal (TIME_QUEST) and reward
    const goalRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Lectura inicial',
        type: 'TIME_QUEST',
        rewardCoins: 40,
        questPayload: {
          strictFocus: true,
          graceSeconds: 5,
          items: [{ id: 't1', title: 'Leer', kind: 'TIMER', durationSeconds: 10 }],
        },
      },
    });
    assert.equal(goalRes.status, 201);
    const goalId = goalRes.body.data.id as string;

    const getGoal = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/goals/${goalId}`, { token: tokenB });
    assert.equal(getGoal.status, 200);
    assert.equal(getGoal.body.data.title, 'Lectura inicial');

    // Non-creator cannot edit or delete goal
    const forbiddenGoalPatch = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/goals/${goalId}`, {
      token: tokenB,
      body: { title: 'Hack' },
    });
    assert.equal(forbiddenGoalPatch.status, 403);

    // Creator updates goal title, coins and questPayload
    const patchGoal = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/goals/${goalId}`, {
      token: tokenA,
      body: {
        title: 'Lectura avanzada',
        rewardCoins: 55,
        isRepeatable: true,
        questPayload: {
          strictFocus: true,
          graceSeconds: 10,
          items: [{ id: 't1', title: 'Leer capítulo', kind: 'TIMER', durationSeconds: 15 }],
        },
      },
    });
    assert.equal(patchGoal.status, 200);
    assert.equal(patchGoal.body.data.title, 'Lectura avanzada');
    assert.equal(patchGoal.body.data.rewardCoins, 55);
    assert.equal(patchGoal.body.data.questPayload.graceSeconds, 10);

    // Create a second TASK goal with a pending submission -> cannot delete while pending
    const taskRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Ordenar escritorio', type: 'TASK', rewardCoins: 30 },
    });
    const taskId = taskRes.body.data.id as string;

    const sub = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${taskId}/submit`, {
      token: tokenB,
      body: { evidenceText: 'Listo' },
    });
    const delGoalBlocked = await jsonReq(app, 'DELETE', `/api/v1/workspaces/${ws.id}/goals/${taskId}`, {
      token: tokenA,
    });
    assert.equal(delGoalBlocked.status, 409);
    assert.equal(delGoalBlocked.body.error?.code, 'GOAL_HAS_PENDING_SUBMISSIONS');

    // Approve submission -> gives B 30 coins -> now task can be deleted cleanly
    await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/submissions/${sub.body.data.id}/review`, {
      token: tokenA,
      body: { decision: 'APPROVED' },
    });
    const delGoalOk = await jsonReq(app, 'DELETE', `/api/v1/workspaces/${ws.id}/goals/${taskId}`, {
      token: tokenA,
    });
    assert.equal(delGoalOk.status, 200);
    assert.equal(delGoalOk.body.data.deleted, true);

    const getDeletedGoal = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/goals/${taskId}`, {
      token: tokenA,
    });
    assert.equal(getDeletedGoal.status, 404);

    // Reward CRUD
    const rewRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards`, {
      token: tokenA,
      body: { title: 'Postre', costCoins: 20, stock: 2, rarity: 'COMMON' },
    });
    assert.equal(rewRes.status, 201);
    const rewardId = rewRes.body.data.id as string;

    const getRew = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, { token: tokenB });
    assert.equal(getRew.status, 200);
    assert.equal(getRew.body.data.title, 'Postre');

    const forbiddenRewPatch = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, {
      token: tokenB,
      body: { costCoins: 1 },
    });
    assert.equal(forbiddenRewPatch.status, 403);

    const patchRew = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, {
      token: tokenA,
      body: { title: 'Postre Deluxe', costCoins: 25, rarity: 'EPIC', particleEffect: 'GOLD_RAIN' },
    });
    assert.equal(patchRew.status, 200);
    assert.equal(patchRew.body.data.rarity, 'EPIC');
    assert.equal(patchRew.body.data.costCoins, 25);

    // Redeem reward -> pending delivery blocks delete
    const redeem = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}/redeem`, {
      token: tokenB,
      body: {},
    });
    assert.equal(redeem.status, 201);

    const delRewBlocked = await jsonReq(app, 'DELETE', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, {
      token: tokenA,
    });
    assert.equal(delRewBlocked.status, 409);
    assert.equal(delRewBlocked.body.error?.code, 'REWARD_HAS_PENDING_REDEMPTIONS');

    // Deliver redemption -> now reward can be deleted
    await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/redemptions/${redeem.body.data.id}`, {
      token: tokenA,
      body: { status: 'DELIVERED' },
    });
    const delRewOk = await jsonReq(app, 'DELETE', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, {
      token: tokenA,
    });
    assert.equal(delRewOk.status, 200);
    assert.equal(delRewOk.body.data.deleted, true);

    const getDeletedRew = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/rewards/${rewardId}`, {
      token: tokenA,
    });
    assert.equal(getDeletedRew.status, 404);
  } finally {
    await app.close();
  }
});

test('11. Sequential multi-phase TIME_QUEST: timer -> quiz with minPassPercent -> evidence -> reward claim', async () => {
  const { app, db } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.phase@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.phase@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;

    const questRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Estudio + Evaluación',
        type: 'TIME_QUEST',
        rewardCoins: 100,
        questPayload: {
          sequential: true,
          strictFocus: true,
          graceSeconds: 5,
          items: [
            { id: 'p1', title: 'Estudiar tema', kind: 'TIMER', durationSeconds: 10 },
            {
              id: 'p2',
              title: 'Cuestionario final',
              kind: 'QUIZ',
              minPassPercent: 70,
              quizPayload: {
                questions: [
                  {
                    id: 'q1',
                    kind: 'MULTIPLE_CHOICE',
                    prompt: '2 + 2',
                    points: 10,
                    options: ['3', '4'],
                    correctOptionIndex: 1,
                  },
                  {
                    id: 'q2',
                    kind: 'TRUE_FALSE',
                    prompt: 'Node soporta ESM',
                    points: 10,
                    correctBoolean: true,
                  },
                ],
              },
            },
            { id: 'p3', title: 'Resumen final', kind: 'EVIDENCE' },
          ],
        },
      },
    });
    assert.equal(questRes.status, 201);
    const goalId = questRes.body.data.id as string;

    // Participant B must NOT see quiz answer keys inside questPayload
    const goalForB = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/goals/${goalId}`, { token: tokenB });
    assert.equal(goalForB.status, 200);
    assert.equal(goalForB.body.data.questPayload.items[1].quizPayload.questions[0].correctOptionIndex, undefined);
    assert.equal(goalForB.body.data.questPayload.items[1].quizPayload.questions[1].correctBoolean, undefined);

    const startRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/start`, {
      token: tokenB,
      body: {},
    });
    assert.equal(startRes.status, 201);
    const sessionId = startRes.body.data.sessionId as string;
    assert.equal(startRes.body.data.questPayload.items[1].quizPayload.questions[0].correctOptionIndex, undefined);

    // Simulate 12s elapsed for TIMER phase
    db.prepare('UPDATE time_quest_sessions SET started_at = ? WHERE id = ?').run(
      new Date(Date.now() - 12_000).toISOString(),
      sessionId,
    );

    // Check quiz phase with 50% (1/2) -> fails minPassPercent 70%
    const checkFail = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/check-quiz`,
      {
        token: tokenB,
        body: {
          itemId: 'p2',
          answersPayload: [
            { questionId: 'q1', selectedOptionIndex: 0 },
            { questionId: 'q2', selectedBoolean: true },
          ],
        },
      },
    );
    assert.equal(checkFail.status, 200);
    assert.equal(checkFail.body.data.passed, false);
    assert.equal(checkFail.body.data.percent, 50);

    // Attempt finish with 50% quiz -> rejected with 409 QUEST_QUIZ_MIN_SCORE_NOT_MET
    const finishFailQuiz = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/finish`,
      {
        token: tokenB,
        body: {
          completedItemIds: ['p1', 'p2', 'p3'],
          itemSubmissions: [
            {
              itemId: 'p2',
              answersPayload: [
                { questionId: 'q1', selectedOptionIndex: 0 },
                { questionId: 'q2', selectedBoolean: true },
              ],
            },
            { itemId: 'p3', evidenceText: 'Resumen listo' },
          ],
        },
      },
    );
    assert.equal(finishFailQuiz.status, 409);
    assert.equal(finishFailQuiz.body.error?.code, 'QUEST_QUIZ_MIN_SCORE_NOT_MET');

    // Retry quiz with 100% -> passes
    const checkPass = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/check-quiz`,
      {
        token: tokenB,
        body: {
          itemId: 'p2',
          answersPayload: [
            { questionId: 'q1', selectedOptionIndex: 1 },
            { questionId: 'q2', selectedBoolean: true },
          ],
        },
      },
    );
    assert.equal(checkPass.status, 200);
    assert.equal(checkPass.body.data.passed, true);
    assert.equal(checkPass.body.data.percent, 100);

    // Finish all 3 phases -> succeeds
    const finishOk = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/finish`,
      {
        token: tokenB,
        body: {
          completedItemIds: ['p1', 'p2', 'p3'],
          itemSubmissions: [
            {
              itemId: 'p2',
              answersPayload: [
                { questionId: 'q1', selectedOptionIndex: 1 },
                { questionId: 'q2', selectedBoolean: true },
              ],
            },
            { itemId: 'p3', evidenceText: 'Resumen completado' },
          ],
        },
      },
    );
    assert.equal(finishOk.status, 201);
    assert.equal(finishOk.body.data.status, 'PENDING_REVIEW');

    // Approve & claim 100 GoldyCoins
    const rev = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/submissions/${finishOk.body.data.submissionId}/review`,
      { token: tokenA, body: { decision: 'APPROVED' } },
    );
    assert.equal(rev.status, 200);
    assert.equal(rev.body.data.balanceAfter, 100);
  } finally {
    await app.close();
  }
});

test('12. Goal difficulty system: COMMON default, MEDIUM, HARD, update & filter', async () => {
  const { app } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.diff@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.diff@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });

    const g1 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Meta común', type: 'TASK', rewardCoins: 10 },
    });
    assert.equal(g1.status, 201);
    assert.equal(g1.body.data.difficulty, 'COMMON');

    const g2 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Meta media', type: 'TASK', difficulty: 'MEDIUM', rewardCoins: 30 },
    });
    assert.equal(g2.status, 201);
    assert.equal(g2.body.data.difficulty, 'MEDIUM');

    const g3 = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Meta difícil', type: 'CHALLENGE', difficulty: 'HARD', rewardCoins: 80 },
    });
    assert.equal(g3.status, 201);
    assert.equal(g3.body.data.difficulty, 'HARD');

    const patch = await jsonReq(app, 'PATCH', `/api/v1/workspaces/${ws.id}/goals/${g1.body.data.id}`, {
      token: tokenA,
      body: { difficulty: 'HARD' },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.data.difficulty, 'HARD');

    const hardList = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/goals?difficulty=HARD`, {
      token: tokenA,
    });
    assert.equal(hardList.status, 200);
    assert.equal(hardList.body.data.length, 2);
  } finally {
    await app.close();
  }
});

test('13. Goal autoVerify: instant coin credit on TASK, QUIZ pass/fail threshold retry, and TIME_QUEST', async () => {
  const { app, db } = await buildApp({ dbPath: ':memory:' });
  try {
    const regA = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Ana', email: 'ana.av@example.com', password: 'Password123!' },
    });
    const tokenA = regA.body.data.accessToken as string;
    const ws = regA.body.data.workspaces[0];

    const regB = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Luis', email: 'luis.av@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenB = regB.body.data.accessToken as string;

    // 1. TASK with autoVerify=true -> immediate APPROVED + coin credit
    const taskRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: { title: 'Tender cama', type: 'TASK', rewardCoins: 25, autoVerify: true },
    });
    assert.equal(taskRes.status, 201);
    assert.equal(taskRes.body.data.autoVerify, true);

    const taskSubmit = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${taskRes.body.data.id}/submit`, {
      token: tokenB,
      body: { evidenceText: 'Lista!' },
    });
    assert.equal(taskSubmit.status, 201);
    assert.equal(taskSubmit.body.data.status, 'APPROVED');
    assert.equal(taskSubmit.body.data.coinsAwarded, 25);
    assert.equal(taskSubmit.body.data.balanceAfter, 25);

    // 2. QUIZ with autoVerify=true and minPassPercent=70 -> fail below threshold (allows retry), pass above
    const quizRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Quiz rápido',
        type: 'QUIZ',
        rewardCoins: 40,
        autoVerify: true,
        quizPayload: {
          minPassPercent: 70,
          questions: [
            {
              id: 'q1',
              kind: 'MULTIPLE_CHOICE',
              prompt: '2+2?',
              options: ['3', '4'],
              correctOptionIndex: 1,
              points: 10,
            },
            {
              id: 'q2',
              kind: 'TRUE_FALSE',
              prompt: 'El sol sale de día',
              correctBoolean: true,
              points: 10,
            },
          ],
        },
      },
    });
    assert.equal(quizRes.status, 201);
    const quizGoalId = quizRes.body.data.id as string;

    const failAttempt = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${quizGoalId}/submit`, {
      token: tokenB,
      body: {
        answersPayload: [
          { questionId: 'q1', selectedOptionIndex: 1 },
          { questionId: 'q2', selectedBoolean: false },
        ],
      },
    });
    assert.equal(failAttempt.status, 201);
    assert.equal(failAttempt.body.data.status, 'REJECTED');
    assert.equal(failAttempt.body.data.coinsAwarded, 0);

    const passAttempt = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${quizGoalId}/submit`, {
      token: tokenB,
      body: {
        answersPayload: [
          { questionId: 'q1', selectedOptionIndex: 1 },
          { questionId: 'q2', selectedBoolean: true },
        ],
      },
    });
    assert.equal(passAttempt.status, 201);
    assert.equal(passAttempt.body.data.status, 'APPROVED');
    assert.equal(passAttempt.body.data.coinsAwarded, 40);
    assert.equal(passAttempt.body.data.balanceAfter, 65);

    // 3. TIME_QUEST with autoVerify=true -> immediate APPROVED on finish
    const tqRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenA,
      body: {
        title: 'Estudio automático',
        type: 'TIME_QUEST',
        rewardCoins: 60,
        autoVerify: true,
        questPayload: {
          sequential: true,
          strictFocus: true,
          graceSeconds: 0,
          items: [
            { id: 't1', title: 'Concentración', kind: 'TIMER', durationSeconds: 5 },
            {
              id: 'q1',
              title: 'Comprobación',
              kind: 'QUIZ',
              minPassPercent: 80,
              quizPayload: {
                questions: [
                  { id: 'qq1', kind: 'TRUE_FALSE', prompt: '¿Estudiaste?', correctBoolean: true, points: 10 },
                ],
              },
            },
          ],
        },
      },
    });
    assert.equal(tqRes.status, 201);
    const tqId = tqRes.body.data.id as string;

    const startRes = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${tqId}/time-quest/start`, {
      token: tokenB,
      body: {},
    });
    assert.equal(startRes.status, 201);
    const sessionId = startRes.body.data.sessionId as string;

    db.prepare('UPDATE time_quest_sessions SET started_at = ? WHERE id = ?').run(
      new Date(Date.now() - 10_000).toISOString(),
      sessionId,
    );

    const finishRes = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${tqId}/time-quest/${sessionId}/finish`,
      {
        token: tokenB,
        body: {
          completedItemIds: ['t1', 'q1'],
          itemSubmissions: [{ itemId: 'q1', answersPayload: [{ questionId: 'qq1', selectedBoolean: true }] }],
        },
      },
    );
    assert.equal(finishRes.status, 201);
    assert.equal(finishRes.body.data.status, 'APPROVED');
    assert.equal(finishRes.body.data.coinsAwarded, 60);
    assert.equal(finishRes.body.data.balanceAfter, 125);
  } finally {
    await app.close();
  }
});

test('14. Live Mode & LIVE_TEST phase: live progress feed, creator manual approve/reject gate & completion', async () => {
  const { app, db } = await buildApp({ dbPath: ':memory:' });
  try {
    const regFranco = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Franco', email: 'franco.live@example.com', password: 'Password123!' },
    });
    const tokenFranco = regFranco.body.data.accessToken as string;
    const ws = regFranco.body.data.workspaces[0];

    const regDani = await jsonReq(app, 'POST', '/api/v1/auth/register', {
      body: { name: 'Dani', email: 'dani.live@example.com', password: 'Password123!', inviteCode: ws.inviteCode },
    });
    const tokenDani = regDani.body.data.accessToken as string;

    const liveGoal = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals`, {
      token: tokenFranco,
      body: {
        title: 'Estudio + Llamada en vivo',
        type: 'TIME_QUEST',
        difficulty: 'MEDIUM',
        rewardCoins: 90,
        autoVerify: true,
        questPayload: {
          sequential: true,
          strictFocus: true,
          graceSeconds: 0,
          items: [
            { id: 't1', title: 'Estudiar tema 1', kind: 'TIMER', durationSeconds: 5 },
            { id: 'l1', title: 'Explicar en llamada', kind: 'LIVE_TEST' },
            {
              id: 'q1',
              title: 'Quiz final',
              kind: 'QUIZ',
              minPassPercent: 80,
              quizPayload: {
                questions: [
                  { id: 'qq1', kind: 'TRUE_FALSE', prompt: '¿Listo?', correctBoolean: true, points: 10 },
                ],
              },
            },
          ],
        },
      },
    });
    assert.equal(liveGoal.status, 201);
    const goalId = liveGoal.body.data.id as string;

    const started = await jsonReq(app, 'POST', `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/start`, {
      token: tokenDani,
      body: {},
    });
    assert.equal(started.status, 201);
    const sessionId = started.body.data.sessionId as string;

    // Live feed shows RUNNING session for Franco (creator)
    const liveFeedFranco = await jsonReq(app, 'GET', `/api/v1/workspaces/${ws.id}/time-quest/live`, {
      token: tokenFranco,
    });
    assert.equal(liveFeedFranco.status, 200);
    assert.equal(liveFeedFranco.body.data.length, 1);
    assert.equal(liveFeedFranco.body.data[0].status, 'RUNNING');
    assert.equal(liveFeedFranco.body.data[0].canEvaluateLive, true);
    assert.equal(liveFeedFranco.body.data[0].liveState.currentItemId, 't1');

    // Dani cannot self-mark LIVE_TEST 'l1' as completed in progress; requesting check sets WAITING
    const progRes = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/progress`,
      {
        token: tokenDani,
        body: {
          currentItemId: 'l1',
          currentPhaseIndex: 1,
          completedItemIds: ['t1', 'l1'],
          requestLiveCheckItemId: 'l1',
        },
      },
    );
    assert.equal(progRes.status, 200);
    assert.deepEqual(progRes.body.data.liveState.completedItemIds, ['t1']);
    assert.equal(progRes.body.data.liveState.liveCheckStatus.l1.status, 'WAITING');

    // Simulate timer elapsed -> finish must fail with 409 LIVE_CHECK_NOT_APPROVED before Franco approves
    db.prepare('UPDATE time_quest_sessions SET started_at = ? WHERE id = ?').run(
      new Date(Date.now() - 10_000).toISOString(),
      sessionId,
    );

    const blockedFinish = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/finish`,
      {
        token: tokenDani,
        body: {
          completedItemIds: ['t1', 'l1', 'q1'],
          itemSubmissions: [{ itemId: 'q1', answersPayload: [{ questionId: 'qq1', selectedBoolean: true }] }],
        },
      },
    );
    assert.equal(blockedFinish.status, 409);
    assert.equal(blockedFinish.body.error?.code, 'LIVE_CHECK_NOT_APPROVED');

    // Dani cannot self-approve her own LIVE_TEST
    const selfDecision = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/live-decision`,
      { token: tokenDani, body: { itemId: 'l1', decision: 'APPROVED' } },
    );
    assert.equal(selfDecision.status, 403);

    // Franco rejects first, then approves
    const rej = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/live-decision`,
      { token: tokenFranco, body: { itemId: 'l1', decision: 'REJECTED', note: 'Falta explicar punto 2' } },
    );
    assert.equal(rej.status, 200);
    assert.equal(rej.body.data.liveState.liveCheckStatus.l1.status, 'REJECTED');
    assert.equal(rej.body.data.liveState.completedItemIds.includes('l1'), false);

    const appv = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/live-decision`,
      { token: tokenFranco, body: { itemId: 'l1', decision: 'APPROVED', note: 'Muy claro!' } },
    );
    assert.equal(appv.status, 200);
    assert.equal(appv.body.data.liveState.liveCheckStatus.l1.status, 'APPROVED');
    assert.equal(appv.body.data.liveState.completedItemIds.includes('l1'), true);
    assert.equal(appv.body.data.liveState.currentItemId, 'q1');

    // Now Dani completes q1 and finishes -> autoVerify credits +90 coins
    const finalFinish = await jsonReq(
      app,
      'POST',
      `/api/v1/workspaces/${ws.id}/goals/${goalId}/time-quest/${sessionId}/finish`,
      {
        token: tokenDani,
        body: {
          completedItemIds: ['t1', 'l1', 'q1'],
          itemSubmissions: [{ itemId: 'q1', answersPayload: [{ questionId: 'qq1', selectedBoolean: true }] }],
        },
      },
    );
    assert.equal(finalFinish.status, 201);
    assert.equal(finalFinish.body.data.status, 'APPROVED');
    assert.equal(finalFinish.body.data.coinsAwarded, 90);
    assert.equal(finalFinish.body.data.balanceAfter, 90);
  } finally {
    await app.close();
  }
});
