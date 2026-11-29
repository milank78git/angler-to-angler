import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';

const by = (id) => document.getElementById(id);
const example = {
  id: 'c0a00000-0000-4000-8000-000000000001',
  revision: 2,
  title: 'Along the reeds',
  author: 'River angler',
  species: 'Esox lucius',
  access: 'shore',
  day: '2025-01-15',
  technique: 'Cast along the inside edge.',
  mine: false,
  withdrawn: false,
  myRating: null,
  offerRating: { count: 0 },
};

// Drive the shipped entry point. Reject every unexpected financial request at the native boundary.
export async function freeTipJourneys({ check, words, mounted, tab }) {
  async function visit(options, exercise) {
    const old = window.Device.profileRequest,
      play = window.PlayMarket,
      calls = [];
    let current = { ...example, ...options.item };
    if (options.play)
      window.PlayMarket = {
        refresh() {
          assert.fail('Billing inventory queried');
        },
        buy() {
          assert.fail('Checkout opened');
        },
      };
    window.Device.profileRequest = (id, op, body) => {
      const send = (status, value) => queueMicrotask(() => window.profileReply(id, status, value));
      if (op !== 'tips') {
        assert.ok(!/^(commerce|market_)/.test(op), op);
        return old(id, op, body);
      }
      const { op: action, args } = JSON.parse(body);
      calls.push({ action, args });
      if (action === 'list')
        return send(200, { items: options.empty ? [] : [current], hasArchive: !!options.archive });
      if (action === 'detail' || action === 'archive') return send(options.missing ? 404 : 200, current);
      if (action === 'rate') {
        if (options.stale) {
          current = { ...current, revision: 3, technique: 'The revised instructions.' };
          return send(409, {});
        }
        current = {
          ...current,
          myRating: { accuracy: args.accuracy, technique: args.technique, match: args.preview_match },
        };
      }
      return send(200, {});
    };
    try {
      await tab('waters');
      by('home-market').click();
      await mounted('marketShelf');
      assert.equal(by('commerce-wallet'), null);
      assert.equal(by('market-activate'), null);
      await exercise(calls);
      await tab('waters');
    } finally {
      window.Device.profileRequest = old;
      if (play === undefined) delete window.PlayMarket;
      else window.PlayMarket = play;
    }
  }
  async function open() {
    by('offer-0').click();
    await mounted('marketDetail');
  }
  for (const play of [false, true]) {
    await check('tips/read-without-wallet/' + (play ? 'play' : 'pilot'), () =>
      visit({ play }, async (calls) => {
        await open();
        assert.equal(by('market-technique').textContent, example.technique);
        assert.equal(by('market-buy'), null);
        assert.equal(by('market-edit'), null);
        assert.deepEqual(
          calls.map((x) => x.action),
          ['list', 'detail'],
        );
      }),
    );
  }
  await check('tips/empty-list-can-publish', () =>
    visit({ empty: true }, async () => {
      assert.ok(by('screen').textContent.includes(words('common.no_tips_here_yet')));
      assert.ok(by('market-create'));
      assert.equal(by('shelf-archive'), null);
    }),
  );
  await check('tips/own-active-tip', () =>
    visit({ item: { mine: true } }, async () => {
      await open();
      assert.ok(by('market-edit'));
      assert.ok(by('market-withdraw'));
      assert.equal(by('rating-form'), null);
    }),
  );
  await check('tips/own-withdrawn-tip', () =>
    visit({ item: { mine: true, withdrawn: true } }, async () => {
      by('shelf-mine').click();
      await mounted('marketShelf');
      await open();
      assert.equal(by('market-technique').textContent, example.technique);
      assert.equal(by('market-edit'), null);
      assert.equal(by('rating-form'), null);
    }),
  );
  await check('tips/withdrawn-reader-link', () =>
    visit({ missing: true }, async () => {
      await open();
      assert.ok(by('market-reload'));
      assert.equal(by('market-technique'), null);
    }),
  );
  await check('tips/private-historical-copy', () =>
    visit({ archive: true }, async (calls) => {
      by('shelf-archive').click();
      await mounted('marketShelf');
      await open();
      assert.equal(calls.at(-1).action, 'archive');
      assert.equal(by('market-technique').textContent, example.technique);
      assert.equal(by('rating-form'), null);
    }),
  );
  await check('tips/previous-reader-rating', () =>
    visit({ item: { myRating: { accuracy: 4, technique: 5, match: 3 } } }, async () => {
      await open();
      assert.ok(by('my-rating'));
      assert.equal(by('rating-form'), null);
    }),
  );
  for (const result of ['cancel', 'save', 'stale']) {
    await check('tips/rating/' + result, () =>
      visit({ stale: result === 'stale' }, async (calls) => {
        await open();
        const form = by('rating-form');
        assert.equal(form.checkValidity(), false);
        for (const [key, n] of [
          ['accuracy', 4],
          ['technique', 5],
          ['match', 3],
        ])
          form.querySelector('[name="' + key + '"][value="' + n + '"]').click();
        form.requestSubmit();
        assert.ok(by('confirmation').open);
        assert.ok(!calls.some((x) => x.action === 'rate'));
        by(result === 'cancel' ? 'confirmation-cancel' : 'confirmation-accept').click();
        await nextTurn();
        if (result === 'cancel') {
          assert.ok(!calls.some((x) => x.action === 'rate'));
          window.handleBack();
          by('confirmation-accept').click();
          await mounted('marketShelf');
          return;
        }
        await mounted('marketDetail');
        assert.deepEqual(calls.find((x) => x.action === 'rate').args, {
          offer_id: example.id,
          expected_revision: 2,
          accuracy: 4,
          technique: 5,
          preview_match: 3,
        });
        if (result === 'save') {
          assert.ok(by('my-rating'));
          assert.equal(by('rating-form'), null);
        } else {
          assert.equal(by('market-technique').textContent, 'The revised instructions.');
          assert.ok(by('rating-form'));
        }
      }),
    );
  }
  await check('tips/editor-without-price-or-quota', () =>
    visit({ play: true }, async (calls) => {
      by('market-create').click();
      await mounted('marketEditor');
      assert.equal(by('offer-price'), null);
      assert.equal(by('offer-limit'), null);
      assert.ok(by('offer-technique'));
      assert.deepEqual(
        calls.map((x) => x.action),
        ['list'],
      );
    }),
  );
}
