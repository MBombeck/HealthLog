-- The built-in mood tags and cycle symptoms come back where a wipe took them.
--
-- "Delete all data" for the whole server deleted every row of
-- `mood_tag_categories`, `mood_tags` and `cycle_symptoms`, the built-in
-- entries (`user_id` NULL) included, on every release from 1.37.1 on where
-- the wipe went through. Only the migrations that seed them ever insert those
-- rows, and a migration runs once, so an install that wiped has had no
-- built-in tag or symptom since, and no custom tag either: a custom tag needs
-- the built-in category `custom`. The wipe leaves them alone from this
-- release on (`WIPE_CATALOGUE_MODELS` in `src/lib/data-wipe/wipe-plan.ts`).
--
-- The rows are the ones a fresh install holds at this migration, with the
-- same ids. A row whose id or key exists is left exactly as it is, so on an
-- install that never wiped this file changes nothing.
--
-- Reversibility: nothing to undo; the rows are what 0101 to 0286 seeded.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    INSERT INTO "mood_tag_categories"
        ("id", "key", "label_key", "icon", "sort_order", "is_active")
    VALUES
        ('mtc_feelings', 'feelings', 'mood.tagCategory.feelings', 'Heart', 0, true),
        ('mtc_sleep', 'sleep', 'mood.tagCategory.sleep', 'BedDouble', 1, true),
        ('mtc_health', 'health', 'mood.tagCategory.health', 'HeartPulse', 2, true),
        ('mtc_social', 'social', 'mood.tagCategory.social', 'Users', 3, true),
        ('mtc_work', 'work', 'mood.tagCategory.work', 'Briefcase', 4, true),
        ('mtc_hobbies', 'hobbies', 'mood.tagCategory.hobbies', 'Palette', 5, true),
        ('mtc_factors', 'factors', 'mood.tagCategory.factors', 'SlidersHorizontal', 6, true),
        ('mtc_custom', 'custom', 'mood.tagCategory.custom', 'Tag', 100, true)
    ON CONFLICT DO NOTHING;

    INSERT INTO "mood_tags"
        ("id", "category_id", "key", "label_key", "icon", "sort_order",
         "is_active", "kind", "scale_min", "scale_max", "inverse")
    SELECT v."id", c."id", v."key", v."label_key", v."icon", v."sort_order",
           v."is_active", v."kind", v."scale_min", v."scale_max", v."inverse"
    FROM (VALUES
        ('mt_happy', 'feelings', 'happy', 'mood.tag.happy', 'Smile', 0, false, 'BINARY', 1, 5, false),
        ('mt_excited', 'feelings', 'excited', 'mood.tag.excited', 'Zap', 1, false, 'BINARY', 1, 5, false),
        ('mt_grateful', 'feelings', 'grateful', 'mood.tag.grateful', 'HandHeart', 2, true, 'BINARY', 1, 5, false),
        ('mt_relaxed', 'feelings', 'relaxed', 'mood.tag.relaxed', 'CloudSun', 3, true, 'BINARY', 1, 5, false),
        ('mt_content', 'feelings', 'content', 'mood.tag.content', 'ThumbsUp', 4, false, 'BINARY', 1, 5, false),
        ('mt_tired', 'feelings', 'tired', 'mood.tag.tired', 'Moon', 5, true, 'BINARY', 1, 5, false),
        ('mt_unsure', 'feelings', 'unsure', 'mood.tag.unsure', 'HelpCircle', 6, false, 'BINARY', 1, 5, false),
        ('mt_bored', 'feelings', 'bored', 'mood.tag.bored', 'Meh', 7, false, 'BINARY', 1, 5, false),
        ('mt_tense', 'feelings', 'tense', 'mood.tag.tense', 'AlertTriangle', 8, false, 'BINARY', 1, 5, false),
        ('mt_angry', 'feelings', 'angry', 'mood.tag.angry', 'Flame', 9, true, 'BINARY', 1, 5, false),
        ('mt_stressed', 'feelings', 'stressed', 'mood.tag.stressed', 'Brain', 10, false, 'BINARY', 1, 5, false),
        ('mt_sad', 'feelings', 'sad', 'mood.tag.sad', 'Frown', 11, false, 'BINARY', 1, 5, false),
        ('mt_slept_well', 'sleep', 'slept_well', 'mood.tag.sleptWell', 'Moon', 0, false, 'BINARY', 1, 5, false),
        ('mt_slept_ok', 'sleep', 'slept_ok', 'mood.tag.sleptOk', 'CloudMoon', 1, false, 'BINARY', 1, 5, false),
        ('mt_slept_poorly', 'sleep', 'slept_poorly', 'mood.tag.sleptPoorly', 'MoonStar', 2, false, 'BINARY', 1, 5, false),
        ('mt_early_night', 'sleep', 'early_night', 'mood.tag.earlyNight', 'Clock', 3, false, 'BINARY', 1, 5, false),
        ('mt_worked_out', 'health', 'worked_out', 'mood.tag.workedOut', 'Dumbbell', 0, true, 'BINARY', 1, 5, false),
        ('mt_ate_well', 'health', 'ate_well', 'mood.tag.ateWell', 'Apple', 1, true, 'BINARY', 1, 5, false),
        ('mt_hydrated', 'health', 'hydrated', 'mood.tag.hydrated', 'GlassWater', 2, false, 'BINARY', 1, 5, false),
        ('mt_walked', 'health', 'walked', 'mood.tag.walked', 'Footprints', 3, true, 'BINARY', 1, 5, false),
        ('mt_alcohol', 'health', 'alcohol', 'mood.tag.alcohol', 'Wine', 4, true, 'BINARY', 1, 5, false),
        ('mt_caffeine', 'health', 'caffeine', 'mood.tag.caffeine', 'Coffee', 5, true, 'BINARY', 1, 5, false),
        ('mt_fast_food', 'health', 'fast_food', 'mood.tag.fastFood', 'Pizza', 5, false, 'BINARY', 1, 5, false),
        ('mt_nicotine', 'health', 'nicotine', 'mood.tag.nicotine', 'Cigarette', 6, true, 'BINARY', 1, 5, false),
        ('mt_no_sweets', 'health', 'no_sweets', 'mood.tag.noSweets', 'CandyOff', 6, false, 'BINARY', 1, 5, false),
        ('mt_big_meal', 'health', 'big_meal', 'mood.tag.bigMeal', 'UtensilsCrossed', 7, false, 'BINARY', 1, 5, false),
        ('mt_family', 'social', 'family', 'mood.tag.family', 'Home', 0, true, 'BINARY', 1, 5, false),
        ('mt_friends', 'social', 'friends', 'mood.tag.friends', 'Users', 1, true, 'BINARY', 1, 5, false),
        ('mt_party', 'social', 'party', 'mood.tag.party', 'PartyPopper', 2, true, 'BINARY', 1, 5, false),
        ('mt_alone', 'social', 'alone', 'mood.tag.alone', 'User', 3, true, 'BINARY', 1, 5, false),
        ('mt_productive', 'work', 'productive', 'mood.tag.productive', 'CheckCircle', 0, true, 'BINARY', 1, 5, false),
        ('mt_overtime', 'work', 'overtime', 'mood.tag.overtime', 'Clock', 1, true, 'BINARY', 1, 5, false),
        ('mt_day_off', 'work', 'day_off', 'mood.tag.dayOff', 'LogOut', 2, true, 'BINARY', 1, 5, false),
        ('mt_travel', 'work', 'travel', 'mood.tag.travel', 'Plane', 3, false, 'BINARY', 1, 5, false),
        ('mt_sick_day', 'work', 'sick_day', 'mood.tag.sickDay', 'Thermometer', 4, false, 'BINARY', 1, 5, false),
        ('mt_praise', 'work', 'praise', 'mood.tag.praise', 'ThumbsUp', 5, true, 'BINARY', 1, 5, false),
        ('mt_movies', 'hobbies', 'movies', 'mood.tag.movies', 'Film', 0, true, 'BINARY', 1, 5, false),
        ('mt_reading', 'hobbies', 'reading', 'mood.tag.reading', 'BookOpen', 1, true, 'BINARY', 1, 5, false),
        ('mt_gaming', 'hobbies', 'gaming', 'mood.tag.gaming', 'Gamepad2', 2, true, 'BINARY', 1, 5, false),
        ('mt_music', 'hobbies', 'music', 'mood.tag.music', 'Music', 3, false, 'BINARY', 1, 5, false),
        ('mt_outdoors', 'hobbies', 'outdoors', 'mood.tag.outdoors', 'Trees', 4, true, 'BINARY', 1, 5, false),
        ('mt_factor_work', 'factors', 'factor_work', 'mood.tag.factorWork', 'Briefcase', 0, true, 'RATED', 1, 5, false),
        ('mt_factor_sleep_quality', 'factors', 'factor_sleep_quality', 'mood.tag.factorSleepQuality', 'Moon', 1, false, 'RATED', 1, 5, false),
        ('mt_factor_social', 'factors', 'factor_social', 'mood.tag.factorSocial', 'Users', 1, false, 'BINARY', 1, 5, false),
        ('mt_factor_sadness', 'factors', 'factor_sadness', 'mood.tag.factorSadness', 'CloudRain', 2, true, 'RATED', 1, 5, true),
        ('mt_factor_stress', 'factors', 'factor_stress', 'mood.tag.factorStress', 'Zap', 3, false, 'BINARY', 1, 5, true),
        ('mt_factor_conflict', 'factors', 'factor_conflict', 'mood.tag.factorConflict', 'Swords', 4, false, 'BINARY', 1, 2, true),
        ('mt_factor_family', 'factors', 'factor_family', 'mood.tag.factorFamily', 'Home', 5, false, 'BINARY', 1, 5, false)
    ) AS v ("id", "category_key", "key", "label_key", "icon", "sort_order",
            "is_active", "kind", "scale_min", "scale_max", "inverse")
    JOIN "mood_tag_categories" c ON c."key" = v."category_key"
    ON CONFLICT DO NOTHING;

    INSERT INTO "cycle_symptoms"
        ("id", "category_id", "key", "label_key", "icon", "sort_order",
         "is_active")
    SELECT v."id", c."id", v."key", v."label_key", v."icon", v."sort_order",
           v."is_active"
    FROM (VALUES
        ('cs_cramps', 'physical', 'cramps', 'cycle.symptom.cramps', 'Zap', 0, true),
        ('cs_headache', 'physical', 'headache', 'cycle.symptom.headache', 'Brain', 1, true),
        ('cs_bloating', 'physical', 'bloating', 'cycle.symptom.bloating', 'CircleDot', 2, true),
        ('cs_acne', 'physical', 'acne', 'cycle.symptom.acne', 'Droplet', 3, true),
        ('cs_breast_tenderness', 'physical', 'breast_tenderness', 'cycle.symptom.breastTenderness', 'HeartPulse', 4, true),
        ('cs_fatigue', 'physical', 'fatigue', 'cycle.symptom.fatigue', 'BatteryLow', 5, true),
        ('cs_back_pain', 'physical', 'back_pain', 'cycle.symptom.backPain', 'PersonStanding', 6, true),
        ('cs_insomnia', 'physical', 'insomnia', 'cycle.symptom.insomnia', 'MoonStar', 7, true),
        ('cs_libido_high', 'emotional', 'libido_high', 'cycle.symptom.libidoHigh', 'Flame', 0, true),
        ('cs_libido_low', 'emotional', 'libido_low', 'cycle.symptom.libidoLow', 'Snowflake', 1, true),
        ('cs_mood_swings', 'emotional', 'mood_swings', 'cycle.symptom.moodSwings', 'Drama', 2, true),
        ('cs_food_cravings', 'digestive', 'food_cravings', 'cycle.symptom.foodCravings', 'Cookie', 0, true),
        ('cs_nausea', 'digestive', 'nausea', 'cycle.symptom.nausea', 'Frown', 1, true),
        ('cs_diarrhea', 'digestive', 'diarrhea', 'cycle.symptom.diarrhea', 'Toilet', 2, true),
        ('cs_constipation', 'digestive', 'constipation', 'cycle.symptom.constipation', 'CircleSlash', 3, true)
    ) AS v ("id", "category_key", "key", "label_key", "icon", "sort_order",
            "is_active")
    JOIN "cycle_symptom_categories" c ON c."key" = v."category_key"
    ON CONFLICT DO NOTHING;
END
$migration$;
