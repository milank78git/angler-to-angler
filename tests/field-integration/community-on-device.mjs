// This function is sent to the installed WebView by the existing device driver.
// Interact through the visible controls. The host verifies the committed state independently.
export async function communityOnPhone(action, fixture, controls) {
  const { find, shown, expect, until, click, set, page, confirm } = controls;
  async function market(shelf) {
    await click('#tabwaters');
    if (!find('#home-market')) await click('#tabwaters');
    await page('waters');
    await click('#home-market');
    await page('marketShelf');
    if (shelf !== 'browse') {
      await click('#shelf-' + shelf);
      await page('marketShelf');
      expect(find('#shelf-' + shelf).getAttribute('aria-pressed') === 'true', 'Wrong market shelf');
    }
  }
  const title = fixture.offerTitle || 'Evening at the weir ' + crypto.randomUUID().slice(0, 8);
  const original = 'Fish the sheltered bank after dusk.';
  const revised = 'Use the deeper channel after sunrise.';
  const listing = () =>
    [...document.querySelectorAll('#screen article')].find(
      (row) => row.querySelector('h3')?.textContent === title,
    );
  async function openListing() {
    const row = await until(listing, 'offer on selected shelf');
    row.querySelector('button').click();
    await page('marketDetail');
    expect(find('#screen h1').textContent === title, 'Opened another offer');
  }
  if (action === 'market-publish') {
    await market('mine');
    await click('#market-create');
    await page('marketEditor');
    expect(!find('#offer-price') && !find('#offer-limit'), 'Free tip requested commercial terms');
    set('#offer-title', title);
    set('#offer-country', 'CZ');
    set('#species-filter', 'Esox lucius');
    set('#offer-species', 'Esox lucius');
    set('#offer-technique', original);
    await click('#market-preview');
    expect(find('#confirmation-message').textContent.includes(original), 'Missing published text in preview');
    await confirm(false);
    expect(find('#offer-technique').value === original, 'Lost tip draft');
    await click('#market-preview');
    await confirm(true);
    await page('marketShelf');
    await openListing();
    expect(!find('#rating-editor') && find('#market-technique').textContent===original, 'Owner tip access');
    return { offerTitle:title,seller:Device.subjectId() };
  }
  if (action === 'market-read-rate') {
    await market('browse');
    await openListing();
    expect(find('#market-technique')?.textContent===original && !find('#market-buy') && !find('#market-edit'),'Reader access');
    await click('#rating-editor summary');
    for (const [key,n] of [['accuracy',5],['technique',4],['match',3]]) await click('input[name="'+key+'"][value="'+n+'"]');
    await click('#submit-rating');
    await confirm(false);
    expect(!find('#my-rating'), 'Cancelled rating was stored');
    await click('#submit-rating');
    await confirm(true);
    await until(()=>find('#my-rating'), 'saved reader rating');
    return {buyer:Device.subjectId()};
  }
  if (action === 'market-edit-and-withdraw') {
    await market('mine'); await openListing();
    await click('#market-edit'); await page('marketEditor');
    set('#offer-technique', revised);
    await click('#market-preview'); await confirm(true);
    await until(()=>find('#market-technique')?.textContent===revised,'published revision');
    await click('#market-withdraw'); await confirm(false);
    expect(shown(find('#market-edit')), 'Cancelled withdrawal changed the tip');
    await click('#market-withdraw'); await confirm(true);
    await until(()=>!find('#market-edit') && find('#market-technique')?.textContent===revised,'withdrawn owner copy');
    return;
  }
  if (action === 'market-reopen') {
    await market('browse');
    expect(!listing() && !find('#shelf-archive'), 'Free reading created an entitlement to withdrawn content');
    return;
  }

  // Create the trip and catch through both forms, then publish a month-only card.
  if (action === 'card-draft') {
    await click('#tabtrips');
    if (!find('#add-trip')) await click('#tabtrips');
    await page('trips');
    await click('#add-trip');
    await page('newTrip');
    set('#water-search', 'Private reed bed');
    await click('#use-water-name');
    set('#day', '2024-05-17');
    set('#notes', 'Private landing coordinates 49.6001');
    find('#form').requestSubmit();
    await page('trip');
    await click('#add');
    await page('newCatch');
    set('#catch-search', 'Field perch');
    await click('#catch-suggestions [data-key="manual"]');
    set('#bait', 'Private bait');
    set('#technique', 'Private technique');
    find('#form').requestSubmit();
    await page('trip');
    const source = (await until(() => find('[data-public-catch]'), 'new private catch')).dataset.publicCatch;
    await click('[data-public-catch]');
    await page('publicCardEditor');
    expect(
      !find('#public-day').checked && !find('#public-water'),
      'Private water or exact day selected by default',
    );
    const preview = find('#public-preview');
    expect(
      preview.querySelector('time')?.dateTime === '2024-05' && !preview.textContent.includes('Private'),
      'Private trip fields reached preview',
    );
    await click('#public-publish');
    await confirm(false);
    expect(
      !find('#screen .actions a[href*="#"]') && shown(find('#public-publish')),
      'Cancelling publication created a link',
    );
    return { cardSource: source };
  }
  if (action === 'card-publish') {
    await click('#public-publish');
    await confirm(true);
    const link = await until(() => find('#screen .actions a[href*="#"]'), 'published link');
    return { cardToken: new URL(link.href).hash.slice(1) };
  }
  if (action === 'card-cancel-revoke' || action === 'card-revoke') {
    await click('#screen .actions button.danger');
    await confirm(action === 'card-revoke');
    if (action === 'card-revoke')
      await until(() => shown(find('#public-publish')), 'fresh public card editor');
    else
      expect(
        new URL(find('#screen .actions a').href).hash.slice(1) === fixture.cardToken,
        'Cancellation replaced the public link',
      );
    return;
  }
  throw Error('Unknown community action ' + action);
}
