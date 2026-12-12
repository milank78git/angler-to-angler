import { legalLanguageNote, languageTag } from './i18n.js';
import { page, node, input, action, error, t, dismiss } from './panel.js';
/** Accept only formats issued by the Android client. */
export function invitation(value) {
  const code = value
    .trim()
    .replace(
      /^(?:https:\/\/milank78git\.github\.io\/angler-to-angler\/invite\/?#|app\.anglers\.journal:\/\/group\/join\?code=)/,
      '',
    );
  return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(code) ? code.toLowerCase() : '';
}

/** Reuse the group RPCs for membership, guardian consent and paginated moderation. */
export function groupPages(rpc, account, back, share, board) {
  /** Show the actions permitted by the latest group and guardian state. */
  async function list() {
    const active = page('common.fishing_groups', back);
    action('groups.refresh_groups', list);
    const result = await rpc('groups');
    if (!active()) return;
    if (result.ageBand !== account.band) return error('account.account_sign_in');
    node('p', t('groups.the_service_stores_the_group_name_membership'));
    if (!result.groups.length) node('p', t('groups.you_havent_joined_any_groups_yet'));
    for (const group of result.groups) {
      action('common.fishing_groups', () => detail(group), true).textContent =
        group.name + t(group.owner ? 'groups.owner' : 'groups.member');
      node('p', t('groups.members') + group.memberCount);
    }
    if (account.band === 'adult') {
      action('groups.create_a_group', () => editor(true));
      action('age.family_settings', permissions);
    } else node('p', t('age.group_rule'));
    action('groups.join_with_a_code', () => editor(false));
  }
  /** Require explicit confirmation for each per-child, per-group grant or revocation. */
  async function permissions() {
    const active = page('age.family_settings', list);
    node('p', t('age.link_help'));
    const { items } = await rpc('family_permissions');
    if (!active()) return;
    for (const item of items) {
      node('p', item.name + ' · ' + item.groupName);
      for (const feature of ['tip', 'catch']) {
        const allowed = !item[feature];
        const control = action(allowed ? 'age.allow' : 'age.withdraw', async () => {
          if (
            !confirm(
              item.name +
                ' · ' +
                item.groupName +
                '\n' +
                t(allowed ? 'age.grant_info' : 'age.withdraw_info') +
                legalLanguageNote(),
            )
          )
            return;
          await rpc('family_permission', { child_id: item.child, target: item.group, feature, allowed });
          await permissions();
        });
        control.textContent += ' · ' + t(feature === 'tip' ? 'age.tips' : 'age.catches');
      }
    }
  }
  /** Keep the creation UUID stable when the original response is lost. */
  function editor(create) {
    const key = create ? 'groups.create_a_group' : 'groups.join_with_a_code';
    page(key, list);
    const id = crypto.randomUUID();
    const field = input(create ? 'groups.group_name_2_60_characters' : 'groups.invitation_code');
    action(
      key,
      async () => {
        const value = field.value.trim();
        if (create) {
          if ([...value].length < 2 || [...value].length > 60)
            return error('groups.group_name_2_60_characters');
          await rpc('group_create', { group_id: id, group_name: value });
        } else {
          const code = invitation(value);
          if (!code) return error('groups.paste_the_complete_invitation_code');
          await rpc('group_join', { invite_code: code });
        }
        await list();
      },
      true,
    );
  }
  /** Keep unrestricted membership operations separate from sharing permissions. */
  function detail(group) {
    const { id: group_id, owner, name } = group;
    const active = page('common.fishing_groups', list);
    node('p', name).className = 'account-name';
    if (group.canShareCatch === true || (account.band !== 'child' && group.canShareCatch !== false))
      action('caught', () => posts(group, false));
    if (group.canShareTip === true || (account.band !== 'child' && group.canShareTip !== false))
      action('groups.group_tips', () => posts(group, true));
    if (group.canShareCatch === true || (account.band !== 'child' && group.canShareCatch !== false))
      action('profiles.group_catch_of_the_week', () => {
        dismiss();
        board(group);
      });
    if (owner) {
      /** Revoke any previously issued invitation, including after a restart. */
      async function revoke() {
        if (!confirm(name + '\n' + t('public_cards.revoke_link'))) return;
        await rpc('group_revoke', { group_id });
        await list();
      }
      action('public_cards.revoke_link', revoke);
      action('groups.member_list', () => members(group));
      action('groups.issue_invitation', async () => {
        if (!confirm(t('groups.the_code_lasts_24_hours_a_new'))) return;
        const { code } = await rpc('group_link', { group_id });
        if (!active() || !invitation(code)) return;
        page('groups.invitation_code', () => detail(group));
        input('groups.invitation_code', 'text', code).readOnly = true;
        action('groups.share_code', () =>
          share('https://milank78git.github.io/angler-to-angler/invite/#' + code, ''),
        );
        action('public_cards.revoke_link', revoke);
      });
    }
    action(owner ? 'groups.dissolve_group' : 'groups.leave_group', async () => {
      if (
        !confirm(
          t(owner ? 'groups.dissolve.description' : 'groups.leave.description').replace('{name}', name),
        )
      )
        return;
      await rpc(owner ? 'group_dissolve' : 'group_leave', { group_id });
      await list();
    });
  }
  /** Page through member IDs and require an explicit destructive confirmation. */
  async function members(group, after = undefined) {
    const active = page('groups.member_list', () => detail(group));
    const result = await rpc('group_members', { group_id: group.id, after_id: after });
    if (!active()) return;
    if (!after) node('p', result.ownerName + t('groups.owner'));
    for (const item of result.items) {
      node('p', item.name);
      action('groups.remove_member', async () => {
        if (!confirm(item.name + '\n' + t('groups.remove_member_confirm'))) return;
        await rpc('group_remove_member', { group_id: group.id, member_id: item.id });
        await members(group);
      });
    }
    if (result.next) action('groups.more_members', () => members(group, result.next));
  }
  /** Use opaque server cursors, keeping all user text out of HTML. */
  async function posts(group, tips, cursor = undefined) {
    const group_id = group.id;
    const active = page(tips ? 'groups.group_tips' : 'caught', () => detail(group));
    const result = await rpc(tips ? 'group_tips' : 'group_catches', { group_id, before_position: cursor });
    if (!active()) return;
    action('common.refresh', () => posts(group, tips));
    const rows = tips ? result.tips : result.items;
    if (!rows.length) node('p', t(tips ? 'common.no_tips_here_yet' : 'age.empty_catches'));
    for (const item of rows) {
      node(
        'p',
        item.author + ' · ' + (tips ? new Date(Number(item.postedAt)).toLocaleString(languageTag) : item.day),
      );
      node(
        'p',
        tips
          ? item.text
          : item.species +
              (item.mm == null
                ? ''
                : ' · ' + new Intl.NumberFormat(languageTag).format(item.mm / 10) + ' cm'),
      );
      if (!tips && item.photo) {
        const image = node('img');
        image.src = 'data:image/webp;base64,' + item.photo;
        image.alt = item.species;
      }
      /** Send the exact text that the author saw for optimistic concurrency. */
      async function change(kind) {
        const args = { group_id, post_position: item.position };
        if (kind === 'edit') {
          const message = prompt(t('groups.edit_tip'), item.text)?.trim();
          if (!message || [...message].length > 4096) return;
          Object.assign(args, { message, previous: item.text });
        } else if (
          !confirm(
            t(
              kind === 'report'
                ? 'moderation.report'
                : tips
                  ? 'groups.remove_tip'
                  : 'group_catch.confirm_remove',
            ),
          )
        )
          return;
        if (tips) await rpc('group_tip_change', { ...args, action: kind });
        else await rpc('group_catch_' + kind, args);
        if (!active()) return;
        if (kind === 'report') node('p', t('common.reported'));
        else await posts(group, tips, cursor);
      }
      if (tips && item.mine) action('groups.edit_tip', () => change('edit'));
      else if (tips ? item.position : item.canReport) action('moderation.report', () => change('report'));
      if (item.canRemove) action(tips ? 'groups.remove_tip' : 'group_catch.remove', () => change('remove'));
    }
    if (result.next)
      action(tips ? 'groups.older_tips' : 'age.older_catches', () => posts(group, tips, result.next));
  }
  return list;
}
