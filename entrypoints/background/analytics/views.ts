import { serialized } from './queue'

// The two view events: `page_view` (a console page) and `ui_view` (the extension's UI). What they carry is in
// docs/analytics.md.
//
// They were added because there was nothing between install and export (2026-09-17). For an install with no signal
// after `installed`, they tell apart whether the user never opened the console, opened it but did not go to Firestore,
// or saw the button but did not press it.
//
// These two differ from other events in two ways, and the rules for both are in queue.ts: they are dropped first when
// the cap is hit (`VIEW_EVENTS`), and they are not sent as soon as they are queued but collected for a moment first
// (`scheduleFlush`).

/**
 * The values of `ui` in `ui_view`. **They are a contract from the moment they ship**: renaming one splits the history
 * in Mixpanel.
 * `export_notice` is the card that tells which cells of a basic file differ from the original (2026-09-21,
 * ui/ExportNotice.tsx). **Since 2026-09-30 the notice after a basic export in Firestore > Indexes
 * (indexes/TableFileNotice.tsx: that file is the console's table, so it cannot be used with `firebase deploy`) sends
 * the same value too.** By design no new value was made (the same shell, ui/NoticeShell.tsx, sends it). `$current_url`
 * (`/indexes`) tells which screen the card was on.
 * `panel_doc` is the copy icon in the document header of Panel view (2026-09-23, firestore/PanelDocCopy.tsx). **It
 * fires only once per tab.** That icon is mounted again on every click on a document and there are as many as there are
 * documents, so firing on every mount would turn the event count into the user's click count (the same problem that
 * gave `page_view` a daily cap).
 * `query_history` (the query history box opened by `Recent queries` in the query builder box, 2026-09-24) was removed
 * together with that feature on 2026-10-23. Values sent in the meantime remain in Mixpanel, so do not reuse it with
 * another meaning.
 * `panel_hint` (the popup in Panel view saying "you can export from the query builder", 2026-09-17) was removed
 * together with that popup on 2026-12-14. For the same reason it is not reused.
 * `editor_builder` is the **builder** dialog of the Enterprise query editor (2026-09-25, firestore/EditorBuilder.tsx).
 * One is sent **every time the dialog is opened with the `Query builder` button next to Save** (the fifth version,
 * 2026-09-26; up to the fourth version it was every press of Builder in the `Code | Builder` toggle). The dialog never
 * opens by itself, so there is only one way to open it and the way (`from`) is not sent. It carries only `screen`
 * (`firestore_editor` | `firestore_mongo`): the builder does not read the text of the editor (the fourth version).
 * `read_meter` is the extension page of the read meter (2026-09-26, `entrypoints/meter/main.tsx`). It fires **once when
 * the page opens**, from the module, like the popup (since 2026-09-28; before that it was when the page first
 * determined the license). It is outside the console, so there is no account email. **Unlike the popup it is a page
 * that opens in a tab**, so the background adds the sender tab's `$current_url` and size
 * (message/analytics.message.ts). That URL is `chrome-extension://…/meter.html` **with the query and hash removed**:
 * `?session=<session ID>` in the page URL is a random number that means something only on this device, so it is not
 * sent (`test/analytics.message.test.ts`; for a console URL only the filter values are masked). The only prop is
 * `ui_lang`; **`plan` is not sent.** It was sent on 2026-09-26~27 (free users saw a locked screen and paying users
 * the meter, so that split was the point). On 2026-09-28 the meter was opened to everyone and the split disappeared,
 * and the plan is in the profile (profile.ts). That was before the release, so nothing with `plan` ever shipped. Read
 * counts, databases, paths and session IDs are not sent.
 * `auth_user_details` is the user details card on each row of Authentication > Users (2026-09-30,
 * auth/UserDetails.tsx). One **every time the card is opened** (it opens on click). It carries only `record` (`'found'`
 * | `'missing'`): whether this tab has received that user's record (everyone can use the feature, so this measures
 * whether interception works in real use). Which user it is (UID, email) and the values on the card are not sent.
 * `firestore_import` is the **Firestore import dialog**, opened by the icon at the right of the "Add document" row of a
 * collection in Panel view (2026-10-12, import/ImportDialog.tsx, opened by firestore/import/PanelImport.tsx). One
 * **every time the dialog is opened** (the rule for dialogs that open on click, the same as the builder). The icon
 * being shown is not sent. It has no props: the target (project, database, collection path), the file name and the
 * account are user data and are not sent. It is a console event, so `$current_url` (the console URL of that collection)
 * and `account_email` are included as in any other console `ui_view`. The result of the import (number written,
 * failures) is not sent (not decided yet).
 * `auth_import` is the **Authentication import dialog** of Authentication > Users (2026-10-12, the same dialog shell).
 * Until 2026-10-26 the icon at the right of Export opened it; since then "Several at once" in the "Add user" split
 * button does (the icon was removed; the value still means the same: the dialog was opened). The rules are those of
 * `firestore_import`: one per opening, no props. The `'import'` value of the old extension page is not reused (that
 * version never shipped).
 * `panel_doc_edit` is the **dialog that edits a whole document at once**, opened by the edit icon in the document
 * header of Panel view (2026-10-14, firestore/edit/DocEditDialog.tsx). One **every time the dialog is opened**, with no
 * props: the document path, field names and values are not sent. The result of saving is `doc_edit` of `console_tool`.
 * `'firestore_edit'` of the first attempt never shipped and is not reused.
 * `query_explain` is the **summary card** at the top of the "Query explain" tab in the result card of the query builder
 * and the Enterprise query editor (2026-10-22, firestore/QueryExplainCard.tsx and PipelineExplainCard.tsx). Since
 * 2026-10-23 one is sent **every time the view button (firestore/ExplainViewSelect.tsx) is attached**: the default view
 * is the raw output, so the card is not always attached. The button is attached every time "Query explain" is opened
 * for a run that can be summarized. It carries `screen` (`firestore` | `firestore_editor` | `firestore_mongo`, the same
 * screen values as the export event) and `view` (the view at that moment: `raw` | `split` | `visual`). That tab gets a
 * new body every time it is selected and the card is attached anew then, so one event = the user opened that tab once
 * (the same as the rule for dialogs that open on click). The field names of the index used are user data and are not
 * sent, and neither are the number of results, the reads and the time (for the same reason that the meter treats read
 * counts as user data; the nodes and attributes of the editor's tree are not sent either). It counts whether there are
 * users who open that tab (docs/query-explain-visualization.md §3).
 * `panel_doc_rename` is the **dialog that changes a document ID**, opened by "Change document ID", which we insert in
 * the row menu (the console's ⋮) of the document list in Panel view (2026-10-23, firestore/rename/DocRenameDialog.tsx).
 * One **every time the dialog is opened**, with no props: the document path and ID are not sent. The item being shown
 * in the menu is not sent. The result is `doc_rename` of `console_tool`.
 * `panel_collection_rename` is the **dialog that changes a collection ID**, opened by "Change collection ID", which we
 * insert in the console's ⋮ menus that refer to a collection in Panel view (a row of the root list, a subcollection
 * row, the collection header) (2026-11-09, firestore/rename/CollectionRenameDialog.tsx; the shell is the same as for
 * changing a document ID). One **every time the dialog is opened**, with no props: the collection path and ID are not
 * sent. The result is `collection_rename` of `console_tool`.
 * `quick_queries` is the list of **quick queries** (2026-10-23, firestore/quickQuery/). In Panel view one is sent every
 * time the console's filter card opens (the two rows at the very top of that card; the user pressed the filter icon),
 * and in the query builder and editors every time the box is opened with the `Quick queries` button. It carries only
 * `screen` (`firestore_panel` | `firestore` | `firestore_editor` | `firestore_mongo`).
 * `quick_query_dialog` is the form that creates or edits one: one **every time the form is opened**, with `mode`
 * (`create` | `edit`). When creating it also carries `from` (`new`: `+ New quick query` | `current_filter`: the form
 * that "Save current filter" opens, filled in with the current filter of that place, 2026-12-11). Names, fields and
 * values are not sent as properties (the tab URL is as described at `quick_query` of `ConsoleTool`). Running and saving
 * are `quick_query` and `quick_query_edit` of `console_tool`.
 * `panel_doc_history` is the **document history dialog**, opened by the clock icon in the document header of Panel view
 * (2026-10-23, firestore/history/DocHistoryDialog.tsx). One **every time the dialog is opened**, with no props: the
 * document path is not sent. Free users can open it too (they see the locked screen). The results of reading and
 * restoring are `doc_history` of `console_tool`.
 * `auth_user_edit` is the **edit user dialog**, opened by "Edit user", which we insert in the row menu (the console's
 * ⋮) of Authentication > Users (2026-10-26, auth/editUser/EditUserDialog.tsx). One **every time the dialog is opened**,
 * with no props: the UID, the email and the edited values are not sent. The item being shown in the menu is not sent.
 * The results of reading and saving are `auth_edit_user` of `console_tool`. From 2026-10-24 to 10-26 that place had
 * `auth_user_claims`, of a dialog that edited only claims. It never shipped to the store (it fired only in dev builds)
 * and is not reused with another meaning.
 * `auth_add_user_menu` is the ⋮ menu of the "Add user" split button of Authentication > Users (2026-10-26,
 * auth/addUser/AddUserButton.tsx): **once per mount, the first time it opens** (it opens on hover; the same rule as
 * `export_menu`). It has no props.
 * `auth_add_user` is the **advanced add user dialog**, opened by "Advanced" in that menu
 * (auth/addUser/AddUserDialog.tsx): one **every time the dialog is opened**, with no props. What was chosen and the
 * result of creating are `auth_add_user` of `console_tool`.
 * `panel_list_fields` is the "Fields in list" icon in the collection header of Panel view (2026-12-10,
 * firestore/listFields/PanelListFields.tsx). Like `panel_goto` it fires **once per tab** and has no props. In a
 * database with real-time updates turned off the icon does not appear, so it does not fire. What was chosen is
 * `list_fields` of `console_tool`.
 * `auth_columns` is the "Columns" box in the action row of Authentication > Users (2026-12-10,
 * auth/table/AuthTableTools.tsx). One **every time the box is opened**, with no props. The icon always appears together
 * with Export, so `export_button` counts its impressions. What was chosen is `auth_columns` of `console_tool`.
 * `news_toast` is the one line of news attached to a completion toast (2026-12-13, ui/DoneToast.tsx and newsToast.tsx;
 * utils/news.ts). One **every time the line is shown** (each news item is shown only once), with `news` (the id of the
 * news item, a fixed word written in `NEWS` of utils/news.ts). A toast that shows only the news after an export has the
 * same value. Pressing `View` is `news` of `console_tool`. The line in the popup, the news view and the dot on the
 * button are not sent.
 * `project_claim_dialog` is the **confirmation dialog** opened by a blocked feature when there is no active project yet
 * (2026-12-15, app.content/plan/ClaimProjectDialog.tsx; before that the pricing dialog opened in the same place with
 * `from: project_limit` and `access: unclaimed`). One **every time it is opened**, with `feature` (the feature that was
 * pressed; `ProjectFeature` of projectPlan.ts). The project ID is not sent. Setting the project is `project_claim` of
 * `console_tool`.
 * `result_chart` is the chart of query results (2026-12-15, firestore/chart/ChartView.tsx; the chart button in the
 * result header of the query builder and the query editor draws it in place of the table). One **every time a chart is
 * drawn**: when the button is pressed, and when a new result is drawn after running again while in chart view. It
 * carries `screen` (`firestore` | `firestore_editor` | `firestore_mongo` | `firestore_script`: the result card of a
 * script, 2026-12-16) and `chart_type` (`bar` | `line` | `area` | `donut` | `scatter` | `kpi` | `histogram` | `none`: a
 * result with no field to draw). The button being shown is not sent (it always appears together with Export, so
 * `export_button` counts its impressions). Field names, values, paths and queries are not sent. Changing the settings,
 * exporting and the Gemini suggestion are `result_chart_edit`, `result_chart_export` and `result_chart_ai` of
 * `console_tool`.
 * `script_explain` is the `Query explain` tab of the script result card (2026-12-19,
 * firestore/jsQuery/JsQueryExplain.tsx; one row per request that the run sent). It fires **once per run**: when the
 * user presses the tab and sees the rows of that run, and when the script is run again with the tab open. Going back
 * and forth between tabs within the same run is not counted. It carries only `edition` (`standard` | `enterprise` |
 * `unknown`: not known yet). Paths, conditions, numbers and the raw explain output are not sent. Expanding a row and
 * copying are `script_explain_expand` and `script_explain_copy` of `console_tool`.
 */
export type ViewedUi =
  | 'popup'
  | 'export_button'
  | 'export_menu'
  | 'panel_doc'
  | 'panel_goto'
  | 'pricing_modal'
  | 'license_modal'
  | 'export_notice'
  | 'editor_builder'
  | 'read_meter'
  | 'auth_user_details'
  | 'firestore_import'
  | 'auth_import'
  | 'panel_doc_edit'
  | 'query_explain'
  | 'panel_doc_rename'
  | 'panel_collection_rename'
  | 'quick_queries'
  | 'quick_query_dialog'
  | 'panel_doc_history'
  | 'auth_user_edit'
  | 'auth_add_user_menu'
  | 'auth_add_user'
  | 'panel_list_fields'
  | 'auth_columns'
  | 'news_toast'
  | 'project_claim_dialog'
  | 'result_chart'
  | 'script_explain'

/**
 * The values of `tool` in `console_tool`. **They are a contract from the moment they ship.**
 *
 * This is the **action** event sent by the document ID go-to control of 2026-09-23. It is separate from `ui_view`
 * because that one counts "was it seen" and this one counts "was it pressed", and separate from `export` and `copy`
 * because those two count **data that left the console**, while this only changes the screen. Mixing them would change
 * the meaning of the `export` numbers collected so far (the same reason `copy` is separate).
 *
 * Even with only one value, the name `doc_jump` was kept apart because this event was going to grow. From 2026-09-24 to
 * 10-23 there was also `query_history` (pressing an item of the query history to go to that query: `outcome` `spa` |
 * `navigate`, `source` `console` | `popup`, `same_database`). It was removed with the feature, and values sent in the
 * meantime remain in Mixpanel, so do not reuse it with another meaning.
 *
 * `editor_builder` was added on 2026-09-25 (the builder of the Enterprise query editor, firestore/EditorBuilder.tsx).
 * `outcome` is only `insert`: one each time the user pressed `Insert into editor` in the dialog and the text made by
 * the form **went into** the editor (not sent if it could not be written. When only part can be read back and it is
 * unknown whether it went in, as with lines over 4000 characters, it counts as inserted; the builder closes the dialog
 * in that case too). The builder does not run queries (the fourth version; running is the console's own Run button).
 * Opening and closing the dialog, and adding and moving cards, are not sent (the fifth version, 2026-09-26). `screen`
 * is `firestore_editor` | `firestore_mongo`. Field names, values, paths, the editor text and card types are not sent.
 *
 * `read_meter` was added on 2026-09-26 (the read meter, firestore/ReadMeterTab.tsx). One each time the `Console usage`
 * tab (`Read meter` until 2026-12-11) at the end of the Firestore tab bar was pressed and the extension page
 * (`meter.html`) **opened**. `outcome` is only `open` (not sent if the background could not open it). Neither the tab
 * nor the page depends on the plan (since 2026-09-28; before that the page showed free users a locked screen). `screen`
 * is not sent (the tab also appears outside the Data tab: rules, indexes, usage). The database, the collection path and
 * read counts are not sent.
 *
 * `doc_edit` was added on 2026-10-14 (editing a whole document at once, firestore/edit/DocEditDialog.tsx). One for
 * **each time** Save in the dialog was pressed and we operated the console's field edit forms on the user's behalf.
 * `screen` is `firestore_panel`; `outcome` is `saved` (everything was written) | `failed` (stopped midway) | `stale`
 * (the document changed after the dialog was opened, so nothing was pressed). The numbers are `count_writes` (planned
 * writes), `count_done` (written before it stopped), `count_fields` (top-level fields changed) and `duration`
 * (seconds). With `failed` there is `failure_reason` (`RunFailure` of run.ts, a closed set; the server's text that the
 * console showed in the form is not sent), and a save that continued after a stop has `continued` (2026-10-15). It
 * writes to the console rather than taking data out, so it is not mixed with `export` and `copy`. Since 2026-10-20
 * `method` tells the two ways apart: `console` (above) | `google` (one `commit` with the connected Google account:
 * `count_writes` is 1, `failure_reason` is the code of the Google error, and `stale` means Firestore refused because
 * the version differs. Google's text is not sent).
 *
 * `query_explain_view` was added on 2026-10-23 (the view of query explain, firestore/ExplainViewSelect.tsx). One
 * **every time the view is changed** with the button at the left of the copy button of the console's code block
 * (choosing the current one again sends nothing). It carries only `screen` (`firestore` | `firestore_editor` |
 * `firestore_mongo`) and `view` (the one chosen: `raw` | `split` | `visual`). It is a setting of the device
 * (utils/queryExplainView.ts), so other tabs follow without an event.
 *
 * `doc_rename` was added on 2026-10-23 (changing a document ID, firestore/rename/DocRenameDialog.tsx). One each time
 * "Change ID" in the dialog finishes (with "Move" included if there are subdocuments); leaving with Back or Close is
 * not sent. `screen` is `firestore_panel`, and `method` is always `google` (the console has no UI to change an ID).
 * `outcome` is `renamed` (moved) | `missing` (the document does not exist) | `too_many` or `too_large` (does not fit in
 * one commit; nothing was written) | `exists` (there is already a document at the new path) | `stale` (it changed after
 * it was read) | `failed` (Google refused) | `unconfirmed` (it is unknown whether the write arrived). The numbers are
 * `count_documents` (documents to move), `count_collections` (subcollections walked through), `count_reads` (reads used
 * for checking, an estimate counted by the billing rules), `count_writes` (writes in that commit) and `duration`
 * (seconds); if it stopped before reading, only what is known is sent. With `failed` and `unconfirmed` there are
 * `stage` (`scan` | `commit`) and `failure_reason` (the code of the Google error). Paths, IDs and fields are not sent.
 *
 * `collection_rename` was added on 2026-11-09 (changing a collection ID, firestore/rename/CollectionRenameDialog.tsx).
 * One each time a run finishes (moving all at once, or one round of moving in batches; continuing after a stop is also
 * one); leaving with Back or Close is not sent. `screen` is `firestore_panel` and `method` is always `google`. There
 * are `mode` (`atomic`: a single commit | `batched`: moving in batches; absent if it stopped before reading), `merge`
 * (the collection with the new ID has documents and the user chose "Merge") and, when moving in batches, `resumed`.
 * `outcome` is `renamed` | `missing` (no documents to move) | `exists` (the collection with the new ID has documents:
 * seen before writing, or Google answered `ALREADY_EXISTS`) | `stale` (it changed after it was read) | `stopped` (the
 * user stopped moving in batches) | `failed` | `unconfirmed`. The numbers are `count_documents` (documents moved or to
 * be moved; when moving in batches, the number moved so far), `count_collections` (subcollections, when moving all at
 * once), `count_reads`, `count_writes`, `count_commits` (moving in batches) and `duration`; on failure there are
 * `stage` and `failure_reason`. Paths, IDs and fields are not sent.
 *
 * `quick_query` and `quick_query_edit` were added on 2026-10-23 (quick queries, firestore/quickQuery/). `quick_query`
 * is one each time a quick query is **run** (run.ts). Not sent when it did not run because the value in an asked field
 * is not of that type or there are too many values for the panel card (more than 10); until 2026-10-27 the latter was
 * sent as a `panel_values` failure. It has `screen` (`firestore_panel` | `firestore` | `firestore_editor` |
 * `firestore_mongo`), `outcome` (`run`: it was put into the console, which means applying the filter card in the panel,
 * going to its URL in the query builder (or drawing it again if already at that URL; until 2026-10-27 it did nothing
 * and sent `run`), and writing the text and pressing Run in the editor | `failed`), `asked` (whether the quick query
 * asks for values when it runs) and, with `failed`, `failure_reason` (`QuickRunFailure` of run.ts, a closed set:
 * `blocked` | `no_scope` | `no_collection` | `document_path` | `empty_segment` | `panel_values` | `builder_values` |
 * `editor_write` | `run_button` | `run_disabled` | `panel_field` | `panel_operator` | `panel_value_type` |
 * `panel_value` | `panel_sort` | `panel_apply`). Four of these were added on 2026-10-27: `document_path` and
 * `empty_segment` (the collection field in the editor box is a document path or has an empty segment; before that,
 * `no_collection`), `builder_values` (the list to put into the query builder is over the limits of Standard: 10 for
 * `not-in`, 30 disjunctions for `in` and `array-contains-any`) and `run_disabled` (the editor's Run button was disabled
 * both times, 100ms apart; before that, `run_button`, the same as when it was not found). `panel_values` has not been
 * sent since that day: a saved list is a dimmed pill, and typed values are up to the asked field. The console read
 * Firestore but no data left it, so this is not mixed with `export` and `copy`. `quick_query_edit` is one each time
 * Save or Delete in the form succeeds. `outcome` is only `created` | `updated` | `removed`. A save (`created`,
 * `updated`) adds `name_source` (`typed` | `ai`: whether the user typed the saved name or it is the answer from the
 * console's Gemini; quickQuery/consoleGemini.ts, 2026-12-11). `created` also adds `from` (`new` | `current_filter`:
 * whether the form was opened with "Save current filter", 2026-12-11). From 2026-10-23 to 12-10 there was also `rule`
 * (a name made by rules), and `ai` was only the AI on the device; the names made by rules were removed. Names, fields,
 * values and collections are not sent **as properties**. The `$current_url` of a `quick_query` run in the query builder
 * does contain the `query` holding that quick query and the scope, `scopeName`: the field names as they are, the filter
 * values masked (2026-12-23, `maskQueryInUrl` in utils/consoleQuery.ts, pinned by `test/analytics.message.test.ts`).
 * That is the same as the `page_view` of a run made by hand.
 *
 * `doc_history` was added on 2026-10-23 (document history and restoring, firestore/history/DocHistoryDialog.tsx).
 * `screen` is `firestore_panel`. Each event is one of two things: **a read of the history** (each time the dialog
 * opened and read the first versions, and each time more were loaded, a time was jumped to, or it was read again:
 * `outcome` `loaded` | `failed`, `stage` `read`) or **a restore** (`stage` `restore`, `outcome` `restored` | `stale`
 * (it changed after it was read) | `failed` | `unconfirmed`, `restore_kind` `document` | `fields` | `recreate`,
 * `count_fields` (top-level fields that change)). A free user who finished connecting and saw the locked screen used to
 * be one event with `outcome` `locked` (0 reads, until 2026-11-17. Since that day free users also read and restore the
 * one most recent version, and that read carries `older_locked` (whether the versions before it are locked). Do not
 * reuse `locked` with another meaning). The read side has `pitr` (`enabled` | `disabled` | `unknown`), `deleted`
 * (whether the document does not exist now), `count_versions` (versions read that time), `count_reads` (an estimate
 * counted by the billing rules) and `duration` (seconds). On failure there is `failure_reason` (the code of the Google
 * error). Paths, IDs, fields, values, times and Google's text are not sent.
 *
 * `auth_edit_user` was added on 2026-10-26 (editing a user, auth/editUser/EditUserDialog.tsx; from 2026-10-24 to 10-26
 * it was `auth_claims`, of a dialog that edited only claims. That never shipped to the store and is not reused with
 * another meaning). `screen` is `auth_users` and `method` is always `google` (the console's row menu has no UI for
 * editing). Each event is one of two things: **a read** (each time the dialog opened and read the user, and on each
 * "Read again": `stage` `read`, `outcome` `loaded` | `missing` (no such UID) | `failed`, and if it was read,
 * `count_claims` (top-level claims), `claims_object` (whether the claims are a JSON object and so can be edited) and
 * `count_providers` (linked federated providers)) or **a save** (each time Save is pressed: `stage` `write`, `outcome`
 * `saved` | `stale` (it changed after the dialog was opened, so nothing was written) | `exists` (another user has the
 * new email, the phone number or the provider to link; nothing was written, `conflict` `email` | `phone` | `provider`)
 * | `missing` | `failed` | `unconfirmed` (it is unknown whether it arrived)). A save carries only **which fields were
 * changed**: `changed_email`, `changed_email_verified`, `changed_password`, `changed_phone`, `changed_profile` (display
 * name or photo), `changed_disabled`, `changed_claims` and `linked_provider` (booleans), and `count_unlinked` and
 * `count_claims`. Both have `duration` (seconds) and, on failure, `failure_reason` (the code of the Google error). The
 * UID, email, phone number, name, password, claim names and values, provider IDs and Google's text are not sent.
 *
 * `auth_add_user` was added on 2026-10-26 (the "Add user" split button of Authentication > Users and the advanced add
 * user dialog, auth/addUser/). `screen` is `auth_users`. Each event is one of two things: **a choice** (`stage`
 * `choose`, each time a way is chosen in the split button: `choice` `basic` (opened the console's inline form) |
 * `advanced` (the advanced dialog opened) | `bulk` (the import dialog opened), `from` `button` (the left half) |
 * `menu`) or **a creation** (`stage` `create`, each time "Add user" in the advanced dialog is pressed; `method` is
 * always `google`: `outcome` `created` | `exists` (the lookup before creating found a conflicting user; nothing was
 * written, `conflict` `uid` | `email` | `phone` | `provider`) | `rejected` (Google refused that user; `rejected_kind`
 * `uid` | `email` | `provider` | `other`) | `failed` (the request failed) | `unconfirmed` (it is unknown whether it
 * arrived), and on failure `failure_reason` (the code of the Google error)). A creation carries only **which fields
 * were used**: `with_uid`, `with_email`, `with_password`, `email_verified`, `with_phone`, `with_profile` (display name
 * or photo) and `disabled` (booleans), `count_claims` and `count_providers`, and `duration` (seconds). The UID, email,
 * phone number, name, password, claims, provider IDs and Google's text are not sent.
 *
 * `list_fields` was added on 2026-12-10 (fields shown in the Panel view list,
 * firestore/listFields/PanelListFields.tsx). One **every time a field is added or removed** in the box of the header
 * icon. `screen` is `firestore_panel`, and `count_fields` is the number chosen for that collection after the change
 * (0~3). Field names and the collection path are not sent.
 *
 * `auth_columns` and `auth_table_expand` were added on 2026-12-10 (the table of Authentication > Users, auth/table/).
 * `auth_columns` is one **every time a column is added or removed** in the "Columns" box: `screen` is `auth_users`,
 * `column` (the column name, a fixed word of utils/authUsersTable.ts: `displayName` | `email` | `emailVerified` |
 * `phoneNumber` | `photoURL` | `lastRefreshTime` | `tokensValidAfterTime` | `passwordUpdatedTime` | `expirationTime` |
 * `customClaims` | `multiFactor`), `shown` (whether it was added) and `count_columns` (the number chosen after the
 * change). `auth_table_expand` is one **every time the "Widen table" button is pressed**: `screen` is `auth_users`,
 * `expanded` (whether the table is wide after the press). The users' values are not sent.
 *
 * `quick_query_gemini` was added on 2026-12-11 (the natural language field above the quick query list,
 * firestore/quickQuery/questionStore.ts). One for **each time** the console's Gemini was asked to turn the typed words
 * into a query and the answer was run (sent when it ends). It has `screen` (the same values as `quick_query`),
 * `outcome` (`run`: the answer was put into the console (the same meaning as `run` of `quick_query`) | `failed` |
 * `cancelled`: the user closed the Gemini panel, stopped it with ■, or left that screen in the meantime), `auto_send`
 * (whether auto-send was on in the Gemini settings) and, with `failed`, `failure_reason` (a closed set: `gemini`: the
 * panel could not be opened | `no_query`: the answer could not be read as a query (including a sentence that says why)
 * | `QuickBlock` of support.ts: the query was read but cannot run in that place | `QuickRunFailure` of run.ts: it
 * stopped while being put into the console). This run is not also sent as `quick_query` (`executeQuickQuery` of
 * run.ts). The typed words, Gemini's answer, fields and values are not sent; the `$current_url` of one run in the query
 * builder contains the query with its values masked, as with `quick_query`.
 *
 * `project_claim` was added on 2026-12-13 (the free plan's limit is 1 active project; plan/projectPlan.ts). One **every
 * time the active project is set** with [Activate this project ({ID})] in the pricing dialog while there is none yet (a
 * failure, or another project already being active, is not sent). Since 2026-12-15 a blocked feature opens the
 * confirmation dialog (plan/ClaimProjectDialog.tsx) instead of the pricing dialog; setting it with [Activate] there has
 * the same shape (`from: project_limit`, `feature`, `access: unclaimed`). `from` is where that pricing dialog was
 * opened (`UpgradeSource` of useUpgrade.ts); with `project_limit` it also carries `feature` (the feature that was
 * pressed; `ProjectFeature` of projectPlan.ts) and `access` (always `unclaimed`). The project ID is not sent (it is in
 * `$current_url`).
 *
 * `news` was added on 2026-12-13 (news, utils/news.ts). One **every time the user goes to see** a news item, with
 * `news` (the id of the news item, a fixed word written in `NEWS`) and `from`: `toast`: `View` was pressed in the news
 * line of a completion toast (ui/DoneToast.tsx) | `spot`: a button with a dot was pressed (ui/NewsMark.tsx; the dot
 * disappears then, so it is once per news item). Seeing one in the popup's news view is not sent (the popup sends only
 * its one `ui_view`).
 *
 * `result_chart_edit`, `result_chart_export` and `result_chart_ai` were added on 2026-12-15 (the chart of query
 * results, firestore/chart/). All three carry `screen` (the same values as `result_chart` of `ui_view`).
 * - `result_chart_edit` is one **every time a chart setting is changed**, with `setting` (a closed set of what was
 *   changed: `type` | `x` | `timeUnit` | `y` | `agg` | `series` | `sort` | `top` | `stack` | `bins` | `orientation` |
 *   `logScale` | `zeroBase` | `showValues` | `legend` | `title` | `axisNames` are items of the settings panel,
 *   `candidate` is an alternative chip, `reset` is the reset) and the `chart_type` after the change. The title is sent
 *   once when the field is left, not on every character. Hiding a series by pressing the legend and collapsing the
 *   panel are not sent.
 * - `result_chart_export` is one when an item of the save menu **has finished**, with `format` (`png_copy` | `png_save`
 *   | `svg_save` | `data_copy`) and `chart_type`. Failures are not sent.
 * - `result_chart_ai` is one when a [Gemini suggestion] **ends**, with `outcome` (`applied`: it changed the chart |
 *   `offered`: the user changed a setting while waiting, or the suggestion was caught by a guardrail, so it was shown
 *   only as a chip | `failed` | `cancelled`: the user closed the Gemini panel or stopped it, or the result became
 *   another one in the meantime), `auto_send`, if the suggestion was read `same_as_rule` (whether the suggestion is the
 *   same chart as the rules' default chart), and with `failed`, `failure_reason` (`gemini`: the panel could not be
 *   opened | `unreadable`: the answer could not be read as settings).
 *
 * Field names, values, paths, queries, titles and Gemini's answer are not sent. Since 2026-12-16 charts drawn in the
 * script result card send the same three (and `result_chart` of `ui_view`), with `firestore_script` as `screen`.
 *
 * `script_run`, `script_gemini` and `script_scan` were added on 2026-12-16 (scripts, firestore/jsQuery/ and
 * firestore/schema/).
 * - `script_run` is **one finished run** (jsQuery/runner.ts; sent when it ends even if the user has left the screen).
 *   It carries `outcome` (`done` | `error` | `stopped`: the user pressed `Stop`), `wrote` (whether at least one
 *   document was written; a delete is a write too), `reads` (a range of the number of documents read: `0` | `1-10` |
 *   `11-100` | `101-1000` | `1001-10000` | `10001+`; `readsBucket` of jsQuery/track.ts) and `read_only` (whether it ran
 *   as read-only). Code, logs, return values, error text and paths are not sent.
 * - `script_gemini` is one when a question in the Gemini field **ends** (jsQuery/gemini.ts). It has `outcome`
 *   (`filled`: the editor was filled with the code of the answer | `failed` | `cancelled`: the user closed the Gemini
 *   panel, stopped it with ■, or left that screen in the meantime), `auto_send` and, with `failed`, `failure_reason`
 *   (`gemini`: the panel could not be opened | `no_code`: the answer has no code block). The typed words, the editor
 *   code and Gemini's answer are not sent. Running the filled code is `script_run`. Since 2026-12-16 (stage 4) it also
 *   carries `collections` (the number of collection lines included in the question, in the same ranges as `reads`) and
 *   `light_scan` (whether a light scan was done before asking). Since 2026-12-17 (fixing from the code) it always
 *   carries `last_run` (the last run included in the question: `none` | `done` | `empty` (an empty result) | `error` |
 *   `stopped`), `lines` (whether lines were selected in the editor for the question) and `error_fix` (whether it was
 *   asked with `Fix` on an error), and with `filled` also `change` (`edit`: the changed lines were marked | `new`:
 *   nearly everything changed, so it was treated as new code). `outcome` gained `answered`: Gemini was told to answer
 *   without code if there is nothing to fix (the last run is not an error), and it answered without code. That is not a
 *   failure. `failure_reason` gained `same_code` (the code of the answer is the same as the current code) and
 *   `too_long` (the code was too long, so it was not asked). Line numbers, code, results and error text are not sent.
 * - `script_scan` is one when a scan **ends** (2026-12-16, stage 4; firestore/schema/scan.ts). It carries `outcome`
 *   (`done` | `stopped`: the user pressed ■ | `error`: no permission, and so on), `collections` (the number of
 *   collection path shapes found) and `reads` (the number of documents read); both are in the same ranges as `reads` of
 *   `script_run`. Collection names, paths and fields are not sent.
 *
 * `script_explain_expand` and `script_explain_copy` were added on 2026-12-19 (the query explain tab of scripts,
 * firestore/jsQuery/JsQueryExplain.tsx and track.ts; the tab being seen is `script_explain` of `ui_view`).
 * - `script_explain_expand` is one **every time a row is expanded** (collapsing is not sent). It carries `kind` (the
 *   kind of that row: `query` | `count` | `aggregate` | `pipeline` | `document` | `document_list` | `collection_list`)
 *   and `grouped` (whether the row groups several requests of the same shape).
 * - `script_explain_copy` is one when **the raw explain output was copied** with the copy button at the end of a row
 *   (not sent if the copy fails). `kind` and `grouped` are as above. The copied text (indexes, execution tree, numbers)
 *   is not sent.
 * - From the same day `script_run` always carries `explain_stopped` (why that run stopped attaching explain: `none`:
 *   attached to the end (even if there was no request to attach it to) | `failures`: requests with it attached failed
 *   three times | `network`: a network failure). Earlier `script_run` events do not have this property.
 *
 * `explain_gemini` and `explain_gemini_fix` were added on 2026-12-19 (the ✦ of query explain, "Ask Gemini",
 * firestore/explainGemini/).
 * - `explain_gemini` is one when a question of ✦ **ends** (explainGemini/store.ts). It carries `surface` (`script` |
 *   `builder` | `editor`: where the query explain that was asked about is), `edition` (`standard` | `enterprise` |
 *   `mongo`), `outcome` (`answered`: the answer was read and the explanation box was shown | `failed` | `cancelled`: ■
 *   was pressed or the user closed the Gemini panel), `auto_send`, `light_scan` (scripts: whether a light scan was done
 *   to include the structure in the question), with `failed` `failure_reason` (`gemini`: the panel could not be opened
 *   | `empty`: nothing could be read from the answer), and with `answered` `fix` (whether the answer had fixed code or
 *   a fixed query) and `index` (whether the answer had index JSON). The question, the answer, the code and the text of
 *   query explain are not sent.
 * - `explain_gemini_fix` is one when **the fix was put in** with `Fix it this way` in the explanation box. It carries
 *   `surface`. The code put in is not sent.
 *
 * `explain_gemini_index` was added on 2026-12-20 (the index row of the explanation box: creating an index, progress,
 * before/after comparison, deleting; explainGemini/indexJob.ts). One per stage. It carries `surface` (`script` |
 * `editor`), `edition` (`enterprise` | `mongo`) and `stage` (`created`: the create request was accepted (usage is
 * counted by this) | `built`: it has been built | `compared`: it was run again and before and after were compared |
 * `deleted`: deleted with `Delete index` | `exists`: the same index already existed | `failed`); with `compared` also
 * `used` (whether the new index was used) and `read_units_before` and `read_units_after` (only those known); with
 * `failed` also `failure_reason` (`consent`: no permission, or the consent window was closed | `iam`: that account has
 * no index permission | `other`) and `action` (`create` | `delete`). Collection and field names and Google's error text
 * are not sent.
 *
 * User data is not sent. Only **which way it went, not what was typed** (`outcome`) is: document IDs, collection paths
 * and queries, and the names and values of edited fields are all user data.
 */
export type ConsoleTool =
  | 'doc_jump'
  | 'editor_builder'
  | 'read_meter'
  | 'doc_edit'
  | 'query_explain_view'
  | 'doc_rename'
  | 'collection_rename'
  | 'quick_query'
  | 'quick_query_edit'
  | 'quick_query_gemini'
  | 'doc_history'
  | 'auth_edit_user'
  | 'auth_add_user'
  | 'list_fields'
  | 'auth_columns'
  | 'auth_table_expand'
  | 'project_claim'
  | 'news'
  | 'result_chart_edit'
  | 'result_chart_export'
  | 'result_chart_ai'
  | 'script_run'
  | 'script_gemini'
  | 'script_scan'
  | 'script_explain_expand'
  | 'script_explain_copy'
  | 'explain_gemini'
  | 'explain_gemini_fix'
  | 'explain_gemini_index'

/**
 * The cap on `page_view` that one install sends per day (UTC). The console changes the URL on every click on a
 * document, so a few heavy users push up the total. For the funnel, the first part of the day is enough.
 */
export const PAGE_VIEW_DAILY_LIMIT = 30

/** The `storage.local` key that holds the state of the cap. It is a contract. */
export const PAGE_VIEW_CAP_KEY = 'analyticsPageViewCap'

export type PageViewCap = {
  /** The UTC date, `YYYY-MM-DD`. The Mixpanel project is in UTC, so the day boundary matches it. */
  day: string
  /** The number sent that day. */
  sent: number
  /**
   * The number not sent because of the cap. The next `page_view` that is sent carries it as `page_view_capped`, and it
   * goes back to 0.
   */
  capped: number
}

export type PageViewAdmission = {
  state: PageViewCap
  admitted: boolean
  /** When admitted, the number this event carries as `page_view_capped`. Not included when 0. */
  capped: number
}

/**
 * Whether to send one `page_view`. A pure function.
 *
 * When the date changes, only `sent` goes back to 0. `capped` carries over: on a day that hits the cap no `page_view`
 * goes out after that, so the only way is for the first event of the next day to carry the number cut the day before.
 * So `page_view_capped` is not "the number cut that day" but "the number cut since the last page_view that was sent"
 * (the same meaning as `analytics_dropped`).
 */
export function admitPageView(stored: unknown, now: number): PageViewAdmission {
  const day = new Date(now).toISOString().slice(0, 10)
  const previous = readCap(stored)
  const sent = previous?.day === day ? previous.sent : 0
  const carried = previous?.capped ?? 0

  if (sent >= PAGE_VIEW_DAILY_LIMIT) {
    return { state: { day, sent, capped: carried + 1 }, admitted: false, capped: 0 }
  }

  return { state: { day, sent: sent + 1, capped: 0 }, admitted: true, capped: carried }
}

/**
 * Applies `admitPageView` to the stored state. It waits in the same chain as the queue, so the count stays right even
 * when several tabs send at the same time.
 */
export function takePageViewQuota(now: number = Date.now()): Promise<PageViewAdmission> {
  return serialized(async () => {
    const { [PAGE_VIEW_CAP_KEY]: stored } = await browser.storage.local.get(PAGE_VIEW_CAP_KEY)
    const admission = admitPageView(stored, now)

    await browser.storage.local.set({ [PAGE_VIEW_CAP_KEY]: admission.state })

    return admission
  })
}

function readCap(stored: unknown): PageViewCap | null {
  if (typeof stored !== 'object' || stored === null) {
    return null
  }

  const { day, sent, capped } = stored as Record<string, unknown>

  if (typeof day !== 'string' || typeof sent !== 'number' || typeof capped !== 'number') {
    return null
  }

  return { day, sent, capped }
}
