'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const {
  Semaphore,
  SemaphoreTimeoutError,
} = require('../index.js');

test('semaphore never exceeds its concurrency limit', async () => {
  const sem = new Semaphore(2, 5000);
  let active = 0;
  let maxActive = 0;

  const tasks = Array.from({ length: 6 }, (_, i) =>
    sem.run(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(30);
      active -= 1;
      return i;
    })
  );

  const results = await Promise.all(tasks);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
  assert.equal(maxActive, 2);
  assert.equal(sem.active, 0);
});

test('semaphore releases its slot when the task throws', async () => {
  const sem = new Semaphore(1, 5000);

  await assert.rejects(
    sem.run(async () => {
      throw new Error('boom');
    }),
    /boom/
  );

  const value = await sem.run(async () => 'recovered');
  assert.equal(value, 'recovered');
  assert.equal(sem.active, 0);
});

test('queued work times out with a 503-style error and can recover', async () => {
  const sem = new Semaphore(1, 60);
  const release = await sem.acquire();
  const queued = sem.acquire();

  await assert.rejects(queued, (err) => {
    assert.ok(err instanceof SemaphoreTimeoutError);
    assert.equal(err.status, 503);
    return true;
  });
  assert.equal(sem.queue.length, 0);

  release();
  assert.equal(sem.active, 0);

  const releaseAgain = await sem.acquire();
  assert.equal(sem.active, 1);
  releaseAgain();
  assert.equal(sem.active, 0);
});
