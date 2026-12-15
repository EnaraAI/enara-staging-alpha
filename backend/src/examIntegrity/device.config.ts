// Exam integrity, anti-cheating track C step 6: every number of the device flags in one place (docs/lms/EXAM_DEVICE_FLAGS.md).
// Bump DEVICE_VERSION with any change, so each flag records which numbers raised it (flag.detectorVersion).
//
// These flags never punish: a flag is evidence for the teacher and the director to look at. They are built to stay quiet on the
// innocent cases: moving once from one device to another (a resume), two tabs in one browser, the ENARA page inside Moodle and
// in its own tab on the same computer, a reload, and two classmates who simply have the same kind of phone.

export const DEVICE_VERSION = 'device-v1';
export const DEVICE_SOURCE = 'device';

/** Site switch (on top of the school's exam-integrity switch LMS_EXAM_INTEGRITY_SCHOOLS): off = no device flag is raised. */
export const DEVICE_FLAG = 'LMS_EXAM_DEVICE_FLAGS_ENABLED';

export const DEVICE = {
  /** The events that show someone was using the page on that device at that moment. Not page_hidden / window_blur /
   *  attempt_closed: a phone that locks its screen or a tab the browser closes sends those by itself. */
  activity: ['attempt_opened', 'question_opened', 'question_answered', 'page_visible', 'window_focus', 'paste', 'copy'] as string[],

  /** two_places: one attempt worked on from two devices AT THE SAME TIME (back and forth), not one move from one to the other. */
  twoPlaces: {
    /** A move to the other device counts as "back and forth" only when that device was used within this long before. */
    quickSwitchSec: 120,
    /** Events of two devices closer than this are not trusted for their order (each device's clock is corrected separately). */
    clockToleranceSec: 15,
    /** Returns (the work comes back to a device it left, with quick moves both ways) needed for each strength. Medium is also
     *  reached at `low` returns when both devices answered questions; high needs answers from both. One return (laptop, phone for
     *  a while, laptop again) raises nothing. */
    returns: { low: 2, medium: 3, high: 5 },
    /** Answers needed on a device for it to count as "answered from both". */
    minAnswersEach: 2,
  },

  /** same_device: one device used for two different students' attempts at the same test. */
  sameDevice: {
    /** One after the other on the same device within this many minutes (no overlap): low. Overlapping: medium. Back and forth
     *  between the two students (each must sign in again on that browser): high. */
    closeMin: 10,
    /** Back-and-forth moves between the two students' attempts needed for high. */
    highReturns: 2,
    /** At most this many other attempts are looked at for one device (a shared school computer). */
    maxOthers: 40,
  },

  /** The daily sweep re-checks submitted attempts from these last days (a classmate on the same device may submit later). */
  sweep: { days: 14, limit: 500 },
} as const;

export type DeviceConfig = typeof DEVICE;
