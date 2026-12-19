import { Schema, model, models, type Model } from 'mongoose';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED).
// A student's accessibility settings, set by their teacher or the school's director (workspace admin), never by the student.
// One row per student or per class (CourseInstance). The collection appears on the first write, so no migration is needed.
// Rollback: switch off (nothing reads these rows then); the rows can stay.

export const TEXT_SIZES = [100, 150, 200] as const;
export const WAIT_SECONDS = [0, 3, 6] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export type WaitSeconds = (typeof WAIT_SECONDS)[number];

export interface AccessibilitySettings {
  textSize: TextSize;
  highContrast: boolean;
  reduceMotion: boolean;
  /** The device's own voice (browser speechSynthesis) reads lesson text, questions and tutor replies on a button press. */
  readAloud: boolean;
  /** Live call: captions start switched on. */
  captionsDefault: boolean;
  /** Live call: "your turn" and "time almost up" shown on screen, not only heard. */
  visualAlerts: boolean;
  /** Speaking tasks: a typed answer box next to the microphone. */
  typeInsteadOfSpeaking: boolean;
  /** Live call: this much more silence before the learner's turn counts as finished. */
  extraWaitSeconds: WaitSeconds;
  /** Speaking: no pronunciation marks for this student; everything else is marked as usual. */
  noPronunciationMarks: boolean;
  // Week 2 (docs/accessibility/WEEK2_NOTES.md). Rows saved in week 1 have none of these: they read as off.
  /** Read aloud in ENARA's own tutor voice (sentence by sentence, highlighted), the device voice when it fails. */
  enaraVoice: boolean;
  /** Lesson pictures: the teacher's description shown under each picture and read aloud. */
  pictureDescriptions: boolean;
  /** The student moves and answers by voice (next, back, read, repeat, answer, submit), Arabic or English. */
  voiceCommands: boolean;
  /** A tap-to-build board of symbols that answers and talks to the tutor. */
  symbolBoard: boolean;
}

export const WEEK2_FIELDS = ['enaraVoice', 'pictureDescriptions', 'voiceCommands', 'symbolBoard'] as const;
export const BOOLEAN_FIELDS = ['highContrast', 'reduceMotion', 'readAloud', 'captionsDefault', 'visualAlerts', 'typeInsteadOfSpeaking', 'noPronunciationMarks', ...WEEK2_FIELDS] as const;
export const SETTING_FIELDS = ['textSize', ...BOOLEAN_FIELDS, 'extraWaitSeconds'] as const;

export const NO_SETTINGS: AccessibilitySettings = {
  textSize: 100, highContrast: false, reduceMotion: false, readAloud: false, captionsDefault: false,
  visualAlerts: false, typeInsteadOfSpeaking: false, extraWaitSeconds: 0, noPronunciationMarks: false,
  enaraVoice: false, pictureDescriptions: false, voiceCommands: false, symbolBoard: false,
};

export interface IAccessibilityProfile {
  institutionId: string;
  scope: 'student' | 'class';
  /** A Student id, or a CourseInstance id. */
  targetId: string;
  settings: AccessibilitySettings;
  updatedBy: string;
  updatedByRole: string;
  updatedAt: Date;
}

const settingsSchema = new Schema<AccessibilitySettings>(
  {
    textSize: { type: Number, enum: TEXT_SIZES, required: true },
    highContrast: { type: Boolean, required: true },
    reduceMotion: { type: Boolean, required: true },
    readAloud: { type: Boolean, required: true },
    captionsDefault: { type: Boolean, required: true },
    visualAlerts: { type: Boolean, required: true },
    typeInsteadOfSpeaking: { type: Boolean, required: true },
    extraWaitSeconds: { type: Number, enum: WAIT_SECONDS, required: true },
    noPronunciationMarks: { type: Boolean, required: true },
    // Week 2: not required (week 1 rows have none; they read as off).
    enaraVoice: { type: Boolean, default: false },
    pictureDescriptions: { type: Boolean, default: false },
    voiceCommands: { type: Boolean, default: false },
    symbolBoard: { type: Boolean, default: false },
  },
  { _id: false },
);

const profileSchema = new Schema<IAccessibilityProfile>(
  {
    institutionId: { type: String, required: true },
    scope: { type: String, enum: ['student', 'class'], required: true },
    targetId: { type: String, required: true },
    settings: { type: settingsSchema, required: true },
    updatedBy: { type: String, required: true },
    updatedByRole: { type: String, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'accessibility_profiles', versionKey: false },
);
profileSchema.index({ institutionId: 1, scope: 1, targetId: 1 }, { unique: true });

export const AccessibilityProfile =
  (models.AccessibilityProfile as Model<IAccessibilityProfile>) || model<IAccessibilityProfile>('AccessibilityProfile', profileSchema);
