# Tutorials

## Download every bookmarked series

Choose a download folder in Settings, then click **Download ALL series** in Bookmarks or Downloads.
This checks every bookmark, including series hidden by a filter and chapters marked as viewed.
It queues missing chapters oldest first within each series. Existing downloads, queued chapters,
cooldowns, suspended sources and suspended series are skipped. **Stop scan** leaves queued jobs in place.

Open **Downloads** at the bottom of the window to pause the queue, retry failures or move a chapter
to the front. Pausing keeps finished pages. Removing a job discards its temporary pages.
After a restart HaruNeko restores unfinished jobs and reuses saved pages when the page URLs and
order match. If a website rotates its URLs, the chapter starts again. A single explicit retry
can bypass a cooldown or batch suspension; rate limits and pause controls still apply.

## Schedule checks and downloads

Under **Downloads → Schedule and limits**, enable automatic checks. Leave automatic downloading
off to check without saving chapters. Automatic downloads consider only unviewed chapters.
The app must be running. It checks which series are due at startup and every hour during the
configured local-time window. Equal start and end hours allow all day; a window can cross midnight.

In **Series, sources and library**, choose a bookmark to set its interval:

- **Adaptive** starts with daily checks. An observed gap of at least 20 days between releases
  switches checks to every five days. After 90 days without changes, checks run every 14 days;
  after a year they run every 30 days.
- **Weekly releases** checks daily. **Monthly releases** checks every five days.
- **Custom** uses your chosen number of days. **Completed** allows manual checks only.
  **Suspended** excludes the series from batch scans.

Under **Website health and limits**, choose a website to pause all its tasks, suspend batch
downloads, change chapter concurrency, set a retry cooldown or fetch one page at a time.
List failures and media failures have separate counters. After the recovery interval, the next
eligible check or download tests the website. Manual suspensions remain until you reactivate it.

Bandwidth limits pace completed pages across downloads, so short bursts are possible.
If the runtime cannot determine the native path, enter the absolute path of the same folder
in **Desktop path** for disk space checks, folder opening and post-download commands.
Without this path the free-space check uses browser storage quota.
To run a trusted local program after a download, set the `HARUNEKO_POST_DOWNLOAD` environment
variable before starting the app and enter the same absolute executable path in **Post Command**.
The program receives the output path as its sole argument. Shell expressions are unsupported.

## Verify and maintain your library

**Verify library** refreshes bookmarked chapter lists and inspects matching downloads. It checks
image decoding, ZIP integrity and page counts where known. PDF checks cover the header and end marker.
Review findings under **Series, sources and library**. **Repair missing or incomplete** queues
previously stored chapters that are missing or damaged. Numbering gaps and duplicate reports
are advisory. Enter comma-separated chapter numbers to ignore expected gaps.

To combine sources, bookmark each translation, choose an alternative and select its preferred
source. The preferred series is checked first. Numbered chapters are compared using the chapter number
plus the configured offset. Folder aliases apply to future downloads. Existing files are not moved.
To replace a bookmark, select the replacement and use **Migrate bookmark**. Reading flags match by
chapter ID or title, so unrelated naming conventions may need manual adjustment.

The image viewer records reading position and offers **Resume page**. To reclaim space, choose a
retention period, verify the library and confirm **Clean up read archives**. Only viewed,
unchanged archive or PDF files created by this installation and older than the limit qualify.
Image directories and externally added files are excluded. Zero days disables cleanup.

**History, diagnostics and backup** includes a searchable record of the latest 1,000 events.
Backup files contain bookmarks, reading progress, portable preferences and history. They exclude
media files, temporary pages, folder permissions, executable settings and credentials.
Restore merges bookmarks, accepts legacy bookmark lists and replaces backed-up preferences and history.
Keep backups private: bookmark URLs and error messages may include identifying information.
