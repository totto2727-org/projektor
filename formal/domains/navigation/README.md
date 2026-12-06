# Cold browser navigation and form recovery

The browser has two different states: the document it is displaying and the latest saved record. A renamed issue can be visible at an old URL, and a rejected edit can display text that no other reader can see. Implementing either state as a function of the other loses observable behavior.

## Protocol

| Operation        | Visible contract in the selected, writable workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project creation | From `GET /?workspace=W`, submit the native `POST /projects/new` form. A successful submission returns a private `303` to `/projects/view/SLUG?projectId=P&workspace=W`. The project card links to that same resource. Follow the project navigation's Issues link to `GET /issues?projectId=P&workspace=W`. Compare query parameters by meaning; their printed order is not used to decide the selected project.                                                                                                                 |
| Issue creation   | The project selector in `POST /issues/create` is already set to `P`. Submit a title and optional body as URL-encoded fields. A successful response is a private `303` to `/projects/KEY/issues/N/COSMETIC?workspace=W`. The fixture creates the first issue (`N=1`). The list uses the resulting URL.                                                                                                                                                                                                                             |
| Detail addresses | Identify the saved issue by workspace, project key and positive issue number, not by the cosmetic slug. The examples turn `First issue` into `first-issue` and `Renamed: issue!` into `renamed-issue`. `GET /issues/view?id=I&workspace=W` resolves the same record. When a saved title changes, an old bookmark returns `200` at its original address with the **current** title, body and stable IDs; this is not a redirect to the new slug.                                                                                   |
| Edit rejection   | A native empty required field prevents submission. Three spaces are nonempty to the browser but fail the server's trimmed-title rule. `POST /issues/edit` returns `400` HTML at the submission URL, not the issue or a generic success page. The form retains the submitted title and body, hidden issue/project/workspace fields, an alert and a cancellation link built from the **saved** title. An independent detail/list read still returns the earlier saved record. Following Cancel or the old bookmark drops the draft. |
| Edit success     | Reuse the failed form or edit a fresh detail. On valid submission return a private `303` to the current title URL. Preserve the issue ID and number. Reload list, detail, old bookmark or ID-based address to see the saved title and source. The editable description is Markdown source, not the text of the rendered article.                                                                                                                                                                                                  |

All tested form submissions are same-origin HTTP URL-encoded POSTs. The browser harness and the HTTP driver each post inputs owned by the current document; neither uses a privileged Core write or retries an ambiguous write. The HTTP driver provisions a fresh local workspace through the public API only at `reset`. The browser companion uses an existing disposable workspace and creates its project and issue through native forms.

## Evidence and replay

[forms.fsl](forms.fsl) specifies document location, exchange class, project existence, durable issue revision and retained draft. Its finite closure has 20 states. The two [traces](traces.ndjson) select 33 observations from enabled transitions, including fresh fixtures. The [HTTP driver](public.py) uses only standard Python, reads form values from SSR HTML, follows actual links and makes new HTTP connections to check the catalog, list and detail after each action. A negative control retains the old URL but substitutes the old issue contents after rename. The completeness claim is limited to the finite model; HTTP trace selection does **not** exhaust all schedules or prove that the implementation refines the model.

The independent [Chromium companion](cold.replay.ts) checks focus after the skip link and native required-field failure, keyboard form submission without JS, validation recovery, and an open second tab before and after the save. It runs the repository's desktop and emulated mobile configurations. In its saved-source example, an unknown raw HTML tag remains in the edit source but does not appear as visible text in rendered Markdown. This single rendering example is not a general sanitizer specification.

```sh
FSL=/absolute/path/to/fslc sh formal/check.sh
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/browser/check.py
sh formal/domains/navigation/browser.sh
```

For another disposable implementation, provide same-origin style Web routes, the development fixture identity and one workspace-creation port. No TypeScript, D1 schema, Workerd API, screenshot baseline or `expect` values are sent by the portable replay:

```sh
V=formal/domains/navigation/traces.ndjson
python3 formal/replay.py requests --vectors "$V" > requests.ndjson
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/navigation/public.py --disposable-web http://127.0.0.1:4393 --disposable-api http://127.0.0.1:4392 --workspace projektor < requests.ndjson > observed.ndjson
python3 formal/replay.py compare --vectors "$V" < observed.ndjson
```

Not covered: every field limit or slug fallback; screen readers; visual layout; touch or physical phones; hydration races and concurrent editors; the entire browser history/back cache; role, archive or workspace changes during navigation; nonissue tabs, forms and list filters; every transport/storage failure. The present HTML driver targets these native forms, not the entire HTML form-submission algorithm. Schema inventory and access-selection checks elsewhere do not close these gaps.
