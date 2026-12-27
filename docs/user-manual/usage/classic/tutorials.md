# Tutorials

## Download every bookmarked series

Choose **Settings → General → Media Directory**, then click **Download ALL series** in Bookmarks or Downloads.
This checks every bookmark, including series hidden by a filter and chapters marked as viewed.
Download ALL and automatic downloads check the full chapter list for each series, including
free chapters between stretches of locked chapters. They queue eligible chapters from both ends:
oldest, newest, second oldest, second newest, and so on. For example, if only chapters 1–3,
47, 64 and 98–100 qualify, the order is **1 → 100 → 2 → 99 → 3 → 98 → 47 → 64**.
The chapter list and manual selections keep their usual order. Existing downloads, queued chapters,
cooldowns, suspended sources and suspended series are skipped. **Stop scan** leaves queued jobs in place.
Open **Downloads → Failures** and expand **Last Download ALL** to see separate series and chapter totals.
Choose a skip or failure reason to see the affected entries. Skipped chapters that cannot be
downloaded (paid, login required, region restricted, unreleased, removed, or matched by a
website indicator) are recorded in **Logs → History** with their page URL; use **View log** to jump to the
entry. Skips never count toward website suspension. **Check for updates** sits separately in the
Downloads header: it refreshes chapter lists only and queues nothing.

Open **Downloads** at the bottom of the window. In **Queue → All**, expand a series to pause, retry,
remove or move a chapter to the front. Large lists have **Previous** and **Next** controls.
Pausing keeps finished pages. Removing a job discards its temporary pages.
After a restart HaruNeko restores unfinished jobs and reuses saved pages when the page URLs and
order match. If a website rotates its URLs, the chapter starts again. A single explicit retry
can bypass a cooldown or batch suspension; rate limits and pause controls still apply.

**Downloading** shows active chapters, including those waiting for a save slot. **Scanning**
shows the website, series and progress for each active scan. **Completed** keeps the most recent
successful export of each chapter across restarts. **This session** lists only chapters completed
since startup. Delete a completed row to remove it from the list; the files stay on disk.
Use **Copy path** to copy the saved destination. **Open folder** opens an image directory or
the folder containing an archive. An unverified desktop path is displayed relative to the media
directory and can still be copied.

## Check chapter access and adjust website rules

Classic and Fluent show chapter details supplied by the website. Hover over a truncated row
to read the full text. These details are separate from the chapter title and filename.
Look for **有料** (paid), **要ログイン** (login required), **未公開** (unreleased),
**公開終了** (no longer available) or **閲覧制限** (restricted). Restricted chapters remain
visible but batch actions skip them, including repairs. **閲覧可否不明** means access is unknown.
Unknown chapters can be tried on a first download. If that attempt shows the chapter is paid or
otherwise restricted, other chapters with the same row text (ignoring chapter name and number)
are skipped in later batch runs until a fresh list or a manual retry shows otherwise.
A free offer alone does not clear a retry hold.

1. In Classic, open **Downloads → Check for updates** to load your bookmarked series.
2. Open **Indicators → Indicator Inspector** and choose a website. Counts and examples come from loaded
   chapter lists. A chapter contributes once per label. A label can appear on an owned chapter,
   so its count can exceed the number of skips.
3. Check a label to skip matches or uncheck it to disable the rule. Built-in Japanese rules
   match standalone labels. For a custom rule, enter a literal phrase and choose **Preview phrase**.
   Custom phrases also match within titles, so check the examples before applying them.
4. Review the changes and choose **Apply rules** or **Discard changes**. Rules are saved for
   that website. Explicit parser access takes priority, including purchases. The next refresh
   checks the latest labels again. Removing a text restriction preserves independent cooldowns,
   manual pauses and retry holds.

**Last Download ALL** and **Chapter failures** show the relevant text and matched rule where available.
Each entry links to its History log entry and, where the page URL can be derived, to the chapter
page. **Screenshot** captures the chapter link in its rendered page context on demand; the image
is shown only in the detail view and is not saved.

## Schedule checks and downloads

Under **Downloads → Settings**, enable automatic checks. Leave automatic downloading
off to check without saving chapters. Automatic downloads consider only unviewed chapters.
The app checks for overdue series at startup, on resume or reconnect, and hourly while online
within the configured local-time window. Equal start and end hours allow all day; a window can cross midnight.
On desktops with a system tray, start the app with `HARUNEKO_TRAY=1` to keep it running when
you close the window. Use **Show HaruNeko** or **Quit** in the tray menu. A fully exited app
needs an external scheduler to start it again.

Set **Concurrent scans**, **Concurrent downloads** and **Concurrent filesystem writes** separately.
Each limit ranges from 1 to 8. With five scans and five downloads, up to ten websites can be
active. Idle slots stay with their own queue. A website finishes active downloads before its
scan starts. Other websites can keep downloading. Manual downloads go to the front of the
pending queue. Manual downloads and **Download ALL series** resume a user-paused queue.
After a storage safety pause, correct the storage problem and explicitly resume downloads.

In **Library → Series & sources**, choose a bookmark to set its interval:

- **Adaptive** starts with daily checks. An observed gap of at least 20 days between releases
  switches checks to every five days. After 90 days without changes, checks run every 14 days;
  after a year they run every 30 days.
- **Weekly releases** checks daily. **Monthly releases** checks every five days.
- **Custom** uses your chosen number of days. **Completed** allows manual checks only.
  **Suspended** excludes the series from batch scans.

The series panel shows its next check or the reason checks are on hold. After a failed chapter-list
check, automatic checks wait 1 hour, 6 hours, 1 day, 3 days, then 7 days between attempts.
A successful refresh resets this delay. **Check for updates** can check sooner, subject to website limits.

## Review failures and retry downloads

Open **Downloads → Failures → Chapter failures** to see the reason, qualifying failure count and next retry time or
condition. Filter by **Unavailable** or **Needs review**, or use **Retry** for an individual chapter.
The defaults under **Settings** work as follows:

- Chapter retries wait 7, 14, then 28 days. Five qualifying failed attempts put the chapter
  in **Needs review**. Three consecutive HTTP 404 attempts mark it **Unavailable**.
  Individual page retries, local storage problems and rate limits do not count toward these limits.
- A parser failure waits for review. When the website parser or a shared parsing component
  changes, the next eligible check refreshes chapter access. A viewable chapter affected by the
  parser change gets one paced retry when downloading is enabled. Restricted chapters stay on
  hold until access changes. Uncertain access stays in **Needs review**.
- If every viewable chapter in a complete series fails, HaruNeko immediately suspends batch work
  for the website and logs the incident. Restricted chapters are excluded. A partial selection,
  unknown access, cancellation or a local error cannot establish that the entire series is broken.
- Otherwise, three qualifying website failures across at least two series trigger suspension.
  Chapter-list and media failures are tracked separately. After 24 hours one eligible operation
  tests the affected channel. A failed test can suspend it again. Queued work is preserved.

**Downloads → Websites** opens with **Needs attention** selected. The tab count includes each
affected website once, even when several states apply. Search by name, identifier or reason,
or select **All websites** to manage a healthy or untested site. Click a column heading to sort.
**Details** shows separate chapter-list and media health, recent incidents and controls to suspend
batch downloads, change chapter concurrency, set a retry cooldown or fetch one page at a time.
**Resume** clears a website pause. **Reactivate** clears a suspension. Neither clears a rate limit
or resumes individually paused chapters. An eligible time is the earliest possible test, not a scheduled start.
Expand **Website suspension log** for incident details. Manual suspensions remain until you
reactivate the website. After a successful test, **Retry recovered websites** in **Chapter failures**
retries eligible chapters from that outage while preserving other cooldowns and holds.

Bandwidth limits pace completed pages across downloads, so short bursts are possible.

## Media Directory and desktop actions

Downloads and scans use the folder selected in Settings. **Folder settings** in **Downloads → Library**
opens the same picker. Changing it leaves existing files in place. If asked, grant read and
write access again. HaruNeko verifies the desktop path with a temporary, randomly named file
that it removes after the check. If automatic discovery fails, expand **Advanced: verify desktop path**
and enter the absolute path of the selected folder. A different folder will fail verification.
Without a verified path, opening the folder and running a post command are unavailable, and
the free-space check shows browser quota instead of disk space.

For SMB shares, start with **Concurrent filesystem writes** set to 1. Each writer prepares
up to four images at a time and commits one file at a time. Open **Logs → Filesystem** for
the last 2,000 operations in this session. Filter by path or severity, copy a path or export
matching entries as JSON. These logs include paths and error details; review before sharing.

To run a trusted local program after a download, set the `HARUNEKO_POST_DOWNLOAD` environment
variable before starting the app and enter the same absolute executable path in **Post Command**.
The program receives the output path as its sole argument. Shell expressions are unsupported.

## Verify and maintain your library

**Verify library** refreshes bookmarked chapter lists and inspects matching downloads. It checks
image decoding, ZIP integrity and page counts where known. PDF checks cover the header and end marker.
Review findings under **Library → Findings**. **Repair missing or incomplete** queues
previously stored chapters that are missing or damaged. Numbering gaps and duplicate reports
are advisory. Enter comma-separated chapter numbers to ignore expected gaps.

To combine sources, bookmark each translation, choose an alternative and select its preferred
source. The scheduler checks the linked sources for saved copies before queuing the preferred
eligible source. It compares chapter numbers (including Japanese labels such as `第12話` and
`第12回`) with the configured offset. In **Series & sources**, **Folder alias** overrides the
series directory for future exports from that bookmark. Clearing it restores the original series
name. Existing files stay in place.

**Destination conflict** means different chapters would use the same path. Check the chapter
IDs and existing files before choosing a different destination. HaruNeko does not append
suffixes to resolve conflicts. **Unverified** means inspection could not confirm the contents.
Check the network drive and run **Verify library** again. Unverified entries are excluded
from repair and cleanup.

To replace a bookmark, select the replacement and use **Migrate bookmark**. Only unique,
matching chapter titles transfer reading flags between sources. Check ambiguous entries manually.

The image viewer records reading position and offers **Resume page**. To reclaim space, choose a
retention period, verify the library and confirm **Clean up read archives**. Only viewed,
unchanged archive or PDF files created by this installation and older than the limit qualify.
Cleanup requires an exact local chapter ID. Legacy, imported and migrated marks alone cannot
authorize deletion. Image directories and externally added files are excluded. Zero days disables cleanup.

**Logs → History** includes a searchable record of the latest 1,000 events.
Use **Settings** to export diagnostics or back up and restore the library.
Backup files contain bookmarks, reading progress, portable preferences and history. They exclude
media files, temporary pages, folder permissions, executable settings and credentials.
Restore merges bookmarks, accepts legacy bookmark lists and replaces backed-up preferences and history.
Keep backups private: bookmark URLs and error messages may include identifying information.
