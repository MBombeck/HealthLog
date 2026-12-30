-- Day-month-year with slashes (04/10/2026) as its own date format.
-- DMY keeps its dots. No row changes.
ALTER TYPE "date_format_preference" ADD VALUE IF NOT EXISTS 'DMY_SLASH' AFTER 'DMY';
