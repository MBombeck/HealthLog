import gad7 from "../gad7/tr";
import phq9 from "../phq9/tr";
import sci from "../sci/tr";
import who5 from "../who5/tr";
import type { LocaleWording } from "../types";

/** Every questionnaire in Turkish, loaded as one chunk. */
const wording: LocaleWording = { PHQ9: phq9, GAD7: gad7, WHO5: who5, SCI: sci };

export default wording;
