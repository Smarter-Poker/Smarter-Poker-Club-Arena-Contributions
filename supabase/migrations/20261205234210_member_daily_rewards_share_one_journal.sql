BEGIN;
-- @live-proof: to_regprocedure('public.sp_daily_rewards_v1(text,text,date,text,integer,text)') IS NOT NULL AND to_regprocedure('public.sp_daily_public_profile_cosmetics_v1(uuid)') IS NOT NULL
-- @live-proof: (SELECT count(*) = 28 FROM smarter_private.daily_v1_schedule) AND (SELECT count(*) = 1 FROM smarter_private.daily_v1_rollout)
-- @live-proof: has_function_privilege('authenticated','public.sp_daily_rewards_v1(text,text,date,text,integer,text)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_daily_rewards_v1(text,text,date,text,integer,text)','EXECUTE') AND NOT has_table_privilege('authenticated','smarter_private.daily_v1_days','SELECT')
-- Three Member Journeys, One Chicago-Date Journal. Both Clients Ship Before The Coordinated Cutover.
-- The Shared Private Schema Already Exists. Only This Program's Objects Receive Grants Or Revocations.
CREATE TABLE smarter_private.daily_v1_rollout (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mode text NOT NULL CHECK(mode IN ('staged','active','paused')),
 starts_on date, CHECK(mode='staged' OR starts_on IS NOT NULL)
);
INSERT INTO smarter_private.daily_v1_rollout(singleton,mode) VALUES(true,'staged');
-- Materialize A Member Only On A Deliberate Operation. Reading A Wallet Cannot Create A Stamp Or Grant.
CREATE TABLE smarter_private.daily_v1_members (
 user_id uuid PRIMARY KEY REFERENCES public.profiles(id), starts_on date NOT NULL,
 hub_baseline integer NOT NULL CHECK(hub_baseline>=0), arena_baseline integer NOT NULL CHECK(arena_baseline>=0),
 missions_baseline integer NOT NULL CHECK(missions_baseline>=0)
);
CREATE TABLE smarter_private.daily_v1_days (
  user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
  lane text NOT NULL CHECK(lane IN ('hub','arena','missions')),
  reward_date date NOT NULL, ordinal integer NOT NULL CHECK(ordinal>0),
  items text[] NOT NULL DEFAULT '{}', choice_pending boolean NOT NULL DEFAULT false,
  diamonds smallint NOT NULL DEFAULT 0 CHECK(diamonds IN (0,4)),
  funding_reason text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,lane,reward_date), UNIQUE(user_id,lane,ordinal)
);
CREATE TABLE smarter_private.daily_v1_ownership (
  user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
  item text NOT NULL, earned_on date NOT NULL, activate_by timestamptz, active_until timestamptz,
  equipped_at timestamptz, duration_hours integer, PRIMARY KEY (user_id,item,earned_on)
);
CREATE TABLE smarter_private.daily_v1_answers (
  user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id), reward_date date NOT NULL,
  objective smallint NOT NULL CHECK(objective BETWEEN 0 AND 2),
  owner text NOT NULL CHECK(owner IN ('daily_v1','training','trivia')),
  source_ref text NOT NULL, annotation text,
  PRIMARY KEY(user_id,reward_date,objective), UNIQUE(user_id,owner,source_ref)
);
CREATE TABLE smarter_private.daily_v1_shown (
  user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id), reward_date date NOT NULL,
  PRIMARY KEY(user_id,reward_date)
);
CREATE TABLE smarter_private.daily_v1_items (
  id text PRIMARY KEY, label text NOT NULL, kind text NOT NULL, art text NOT NULL,
  feature text, quantity integer, inventory_cap integer, duration_hours integer
);
CREATE TABLE smarter_private.daily_v1_schedule (
  slot smallint PRIMARY KEY CHECK(slot BETWEEN 1 AND 28), arena text[] NOT NULL, hub text[] NOT NULL
);
CREATE TABLE smarter_private.daily_v1_tasks (
  slot smallint NOT NULL, n smallint NOT NULL CHECK(n BETWEEN 0 AND 2),
  title text NOT NULL, prompt text NOT NULL, options text[] NOT NULL, correct text, owner text,
  PRIMARY KEY(slot,n)
);
CREATE INDEX daily_reward_funded_dates ON smarter_private.daily_v1_days(user_id,reward_date) WHERE diamonds=4;
CREATE INDEX daily_reward_pending_hub ON smarter_private.daily_v1_days(user_id,reward_date) WHERE choice_pending;
INSERT INTO smarter_private.daily_v1_items VALUES
('stamp-1', 'Spade Stamp', 'Passport Stamp', 'stamp1', NULL, NULL, NULL, NULL),
('stamp-2', 'Compass Stamp', 'Passport Stamp', 'stamp2', NULL, NULL, NULL, NULL),
('stamp-3', 'King Stamp', 'Passport Stamp', 'stamp3', NULL, NULL, NULL, NULL),
('stamp-4', 'Blue Steel Stamp', 'Passport Stamp', 'stamp4', NULL, NULL, NULL, NULL),
('stamp-5', 'River Stamp', 'Passport Stamp', 'stamp5', NULL, NULL, NULL, NULL),
('stamp-6', 'Crown Stamp', 'Passport Stamp', 'stamp6', NULL, NULL, NULL, NULL),
('stamp-7', 'Royal Seal Stamp', 'Passport Stamp', 'stamp7', NULL, NULL, NULL, NULL),
('stamp-8', 'Diamond Stamp', 'Passport Stamp', 'stamp8', NULL, NULL, NULL, NULL),
('stamp-9', 'Anchor Stamp', 'Passport Stamp', 'stamp9', NULL, NULL, NULL, NULL),
('stamp-10', 'Knight Stamp', 'Passport Stamp', 'stamp10', NULL, NULL, NULL, NULL),
('stamp-11', 'Silver Edge Stamp', 'Passport Stamp', 'stamp11', NULL, NULL, NULL, NULL),
('stamp-12', 'Dealer Stamp', 'Passport Stamp', 'stamp12', NULL, NULL, NULL, NULL),
('stamp-13', 'Orbit Stamp', 'Passport Stamp', 'stamp13', NULL, NULL, NULL, NULL),
('stamp-14', 'Crown Seal Stamp', 'Passport Stamp', 'stamp14', NULL, NULL, NULL, NULL),
('stamp-15', 'Final Table Stamp', 'Passport Stamp', 'stamp15', NULL, NULL, NULL, NULL),
('stamp-16', 'Chip Tower Stamp', 'Passport Stamp', 'stamp16', NULL, NULL, NULL, NULL),
('stamp-17', 'Pocket Pair Stamp', 'Passport Stamp', 'stamp17', NULL, NULL, NULL, NULL),
('stamp-18', 'Feature Table Stamp', 'Passport Stamp', 'stamp18', NULL, NULL, NULL, NULL),
('stamp-19', 'Trophy Cup Stamp', 'Passport Stamp', 'stamp19', NULL, NULL, NULL, NULL),
('stamp-20', 'Replay Reel Stamp', 'Passport Stamp', 'stamp20', NULL, NULL, NULL, NULL),
('stamp-21', 'Finalist Crest Stamp', 'Passport Stamp', 'stamp21', NULL, NULL, NULL, NULL),
('stamp-22', 'Early Position Stamp', 'Passport Stamp', 'stamp22', NULL, NULL, NULL, NULL),
('stamp-23', 'Hijack Stamp', 'Passport Stamp', 'stamp23', NULL, NULL, NULL, NULL),
('stamp-24', 'Cutoff Stamp', 'Passport Stamp', 'stamp24', NULL, NULL, NULL, NULL),
('stamp-25', 'Button Stamp', 'Passport Stamp', 'stamp25', NULL, NULL, NULL, NULL),
('stamp-26', 'Small Blind Stamp', 'Passport Stamp', 'stamp26', NULL, NULL, NULL, NULL),
('stamp-27', 'Big Blind Stamp', 'Passport Stamp', 'stamp27', NULL, NULL, NULL, NULL),
('stamp-28', 'Position Compass Stamp', 'Passport Stamp', 'stamp28', NULL, NULL, NULL, NULL),
('cosmetic-rivercrest', 'River Crest Badge', 'Permanent Cosmetic', 'rivercrest', NULL, NULL, NULL, NULL),
('cosmetic-midnightdeck', 'Midnight Deck Card Back', 'Permanent Cosmetic', 'midnightdeck', NULL, NULL, NULL, NULL),
('cosmetic-crownframe', 'Crown Frame', 'Permanent Cosmetic', 'crownframe', NULL, NULL, NULL, NULL),
('cosmetic-bluesteeldeck', 'Blue Steel Card Back', 'Permanent Cosmetic', 'bluesteeldeck', NULL, NULL, NULL, NULL),
('cosmetic-replaycover', 'Final Table Replay Cover', 'Permanent Cosmetic', 'replaycover', NULL, NULL, NULL, NULL),
('cosmetic-profilepin', 'Finalist Profile Pin', 'Permanent Cosmetic', 'profilepin', NULL, NULL, NULL, NULL),
('cosmetic-positioncover', 'Position Lab Collection Cover', 'Permanent Cosmetic', 'positioncover', NULL, NULL, NULL, NULL),
('cosmetic-positionpin', 'Position Compass Pin', 'Permanent Cosmetic', 'positionpin', NULL, NULL, NULL, NULL),
('shelf-shelfgrid', 'Grid Shelf Display', 'Cabinet Display', 'shelfgrid', NULL, NULL, NULL, NULL),
('shelf-shelfgallery', 'Gallery Shelf Display', 'Cabinet Display', 'shelfgallery', NULL, NULL, NULL, NULL),
('arena-bank', '20-Second Time Bank', 'Arena Reward', 'watch', 'time_bank_seconds', '20', '60', NULL),
('arena-rabbit', 'Rabbit Hunt', 'Arena Reward', 'rabbit', 'rabbit_hunt', '1', '2', NULL),
('arena-react2', 'Two Table Reactions', 'Arena Reward', 'reaction', 'throwable', '2', '4', NULL),
('arena-react', 'Table Reaction', 'Arena Reward', 'reaction', 'throwable', '1', '4', NULL),
('arena-cobalt', 'Cobalt Deck', 'Arena Reward', 'cobaltdeck', NULL, NULL, NULL, '24'),
('arena-steel', 'Brushed Steel Felt', 'Arena Reward', 'steelfelt', NULL, NULL, NULL, '24'),
('arena-royal', 'Royal Dealer Button', 'Arena Reward', 'royalbutton', NULL, NULL, NULL, '72'),
('arena-midnight', 'Midnight Deck', 'Arena Reward', 'midnightdeck', NULL, NULL, NULL, '72'),
('arena-pn', 'Position Notes', 'Arena Reward', 'positionnotes', NULL, NULL, NULL, NULL),
('arena-on', 'Pot Odds Notes', 'Arena Reward', 'potoddsnotes', NULL, NULL, NULL, NULL),
('arena-ice', 'Ice Deck', 'Arena Reward', 'icedeck', NULL, NULL, NULL, '24'),
('arena-carbon', 'Carbon Felt', 'Arena Reward', 'carbonfelt', NULL, NULL, NULL, '24'),
('arena-pack', 'Replay Study Pack', 'Arena Reward', 'replaypack', NULL, NULL, NULL, NULL),
('arena-sapphire', 'Sapphire Dealer Button', 'Arena Reward', 'sapphirebutton', NULL, NULL, NULL, '72'),
('arena-blue', 'Blue Steel Deck', 'Arena Reward', 'bluesteeldeck', NULL, NULL, NULL, '72'),
('arena-bookmark', 'Replay Bookmark', 'Arena Reward', 'bookmark', NULL, NULL, NULL, NULL),
('arena-annotation', 'Replay Annotation Template', 'Arena Reward', 'positionnotes', NULL, NULL, NULL, NULL),
('arena-layout', 'Hand-Review Layout', 'Arena Reward', 'layout', NULL, NULL, NULL, '72'),
('arena-session', 'Session Notes', 'Arena Reward', 'sessionnotes', NULL, NULL, NULL, NULL),
('arena-board', 'Board-Reader Layout', 'Arena Reward', 'boardlayout', NULL, NULL, NULL, '24'),
('mission-missionace', 'Mission Ace Badge', 'Lifetime Milestone', 'missionace', NULL, NULL, NULL, NULL),
('mission-analyst', 'Analyst Badge', 'Lifetime Milestone', 'analyst', NULL, NULL, NULL, NULL),
('mission-studypack', 'Final Table Study Pack', 'Lifetime Milestone', 'studypack', NULL, NULL, NULL, NULL),
('mission-worksheet', 'Hand-Analysis Worksheet', 'Lifetime Milestone', 'worksheet', NULL, NULL, NULL, NULL),
('mission-seal', 'Mission Seal', 'Progress', 'medal', NULL, NULL, NULL, NULL),
('mission-diamonds', '4 Diamonds', 'Funded Completion', 'diamonds', NULL, NULL, NULL, NULL),
('hub-record-30', '30 Visits', 'Engraved Recognition', 'honor30', NULL, NULL, NULL, NULL),
('hub-record-60', '60 Visits', 'Engraved Recognition', 'honor60', NULL, NULL, NULL, NULL),
('hub-record-100', '100 Visits', 'Engraved Recognition', 'honor100', NULL, NULL, NULL, NULL),
('hub-record-365', 'First-Year Visits Recognition', 'Engraved Recognition', 'honor365', NULL, NULL, NULL, NULL),
('hub-record-730', 'Annual Visits Recognition', 'Engraved Recognition', 'honorannual', NULL, NULL, NULL, NULL),
('arena-record-30', '30 Check-Ins', 'Engraved Recognition', 'honor30', NULL, NULL, NULL, NULL),
('arena-record-60', '60 Check-Ins', 'Engraved Recognition', 'honor60', NULL, NULL, NULL, NULL),
('arena-record-100', '100 Check-Ins', 'Engraved Recognition', 'honor100', NULL, NULL, NULL, NULL),
('arena-record-365', 'First-Year Check-Ins Recognition', 'Engraved Recognition', 'honor365', NULL, NULL, NULL, NULL),
('arena-record-730', 'Annual Check-Ins Recognition', 'Engraved Recognition', 'honorannual', NULL, NULL, NULL, NULL),
('missions-record-30', '30 Seals', 'Engraved Recognition', 'honor30', NULL, NULL, NULL, NULL),
('missions-record-60', '60 Seals', 'Engraved Recognition', 'honor60', NULL, NULL, NULL, NULL),
('missions-record-100', '100 Seals', 'Engraved Recognition', 'honor100', NULL, NULL, NULL, NULL),
('missions-record-365', 'First-Year Seals Recognition', 'Engraved Recognition', 'honor365', NULL, NULL, NULL, NULL),
('missions-record-730', 'Annual Seals Recognition', 'Engraved Recognition', 'honorannual', NULL, NULL, NULL, NULL);
INSERT INTO smarter_private.daily_v1_schedule VALUES
(1, ARRAY['arena-bank','arena-rabbit']::text[], ARRAY[]::text[]),
(2, ARRAY['arena-cobalt']::text[], ARRAY[]::text[]),
(3, ARRAY['arena-react2']::text[], ARRAY[]::text[]),
(4, ARRAY['arena-rabbit','arena-react']::text[], ARRAY[]::text[]),
(5, ARRAY['arena-steel']::text[], ARRAY[]::text[]),
(6, ARRAY['arena-bank']::text[], ARRAY[]::text[]),
(7, ARRAY['arena-royal','arena-midnight']::text[], ARRAY['cosmetic-rivercrest','cosmetic-midnightdeck']::text[]),
(8, ARRAY['arena-pn','arena-on']::text[], ARRAY[]::text[]),
(9, ARRAY['arena-ice']::text[], ARRAY[]::text[]),
(10, ARRAY['arena-bank','arena-rabbit']::text[], ARRAY[]::text[]),
(11, ARRAY['arena-carbon']::text[], ARRAY[]::text[]),
(12, ARRAY['arena-rabbit']::text[], ARRAY[]::text[]),
(13, ARRAY['arena-pack']::text[], ARRAY[]::text[]),
(14, ARRAY['arena-sapphire','arena-blue']::text[], ARRAY['cosmetic-crownframe','cosmetic-bluesteeldeck']::text[]),
(15, ARRAY['arena-bookmark']::text[], ARRAY[]::text[]),
(16, ARRAY['arena-react']::text[], ARRAY[]::text[]),
(17, ARRAY['arena-annotation']::text[], ARRAY[]::text[]),
(18, ARRAY['arena-cobalt']::text[], ARRAY[]::text[]),
(19, ARRAY['arena-bank','arena-react']::text[], ARRAY[]::text[]),
(20, ARRAY['arena-rabbit']::text[], ARRAY[]::text[]),
(21, ARRAY['arena-royal','arena-layout']::text[], ARRAY['cosmetic-replaycover','cosmetic-profilepin']::text[]),
(22, ARRAY['arena-session']::text[], ARRAY[]::text[]),
(23, ARRAY['arena-react2']::text[], ARRAY[]::text[]),
(24, ARRAY['arena-ice']::text[], ARRAY[]::text[]),
(25, ARRAY['arena-rabbit','arena-bank']::text[], ARRAY[]::text[]),
(26, ARRAY['arena-board']::text[], ARRAY[]::text[]),
(27, ARRAY['arena-steel']::text[], ARRAY[]::text[]),
(28, ARRAY['arena-blue','arena-sapphire']::text[], ARRAY['cosmetic-positioncover','cosmetic-positionpin']::text[]);
INSERT INTO smarter_private.daily_v1_tasks VALUES
(1, 0, 'Answer A Free Trivia Question', 'Which Term Describes Consecutive Ranks All In One Suit?', ARRAY['Full House','Straight Flush']::text[], 'Straight Flush', 'trivia'),
(1, 1, 'Finish A Practice Drill', 'Which Community Card Is Dealt Fourth In Hold’em?', ARRAY['The River','The Turn']::text[], 'The Turn', 'training'),
(1, 2, 'Annotate A Sample Hand', 'Write One Observation About A Two-Tone Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(2, 0, 'Choose A Preflop Line', 'Which Notation Describes A Pocket Pair?', ARRAY['87s','88']::text[], '88', 'training'),
(2, 1, 'Rank A Sample Hand', 'In Standard High Poker, Which Made Hand Wins?', ARRAY['A Straight','Three Of A Kind']::text[], 'A Straight', NULL),
(2, 2, 'Finish A Practice Drill', 'In Heads-Up Hold’em, Who Acts Last After The Flop?', ARRAY['The Big Blind','The Button']::text[], 'The Button', 'training'),
(3, 0, 'Record A Sample Hand Read', 'Write One Observation About A Two-Tone Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(3, 1, 'Answer A Free Trivia Question', 'How Many Cards Make Up A Completed High-Poker Hand?', ARRAY['Five','Seven']::text[], 'Five', 'trivia'),
(3, 2, 'Complete A Sandbox Spot', 'With A♣ 8♣ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♠ 7♥ 2♦','K♣ 7♣ 2♠']::text[], 'K♣ 7♣ 2♠', NULL),
(4, 0, 'Annotate A Sample Hand', 'Write One Observation About A Paired Flop That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(4, 1, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['T♣ A♠ 2♥','T♣ T♠ A♥']::text[], 'T♣ T♠ A♥', NULL),
(4, 2, 'Answer A Free Trivia Question', 'Which Term Means Three Cards Of One Rank And Two Of Another?', ARRAY['Full House','Straight Flush']::text[], 'Full House', 'trivia'),
(5, 0, 'Identify The Best Hand', 'What Is The Best Five-Card Hand On The Board 6♣ 6♠ 6♥ T♣ T♠?', ARRAY['Full House','Three Of A Kind']::text[], 'Full House', NULL),
(5, 1, 'Choose A Preflop Line', 'Which Notation Describes A Pocket Pair?', ARRAY['87s','88']::text[], '88', 'training'),
(5, 2, 'Finish A Lesson Checkpoint', 'Which Street Follows The Turn?', ARRAY['The Flop','The River']::text[], 'The River', 'training'),
(6, 0, 'Complete A Sandbox Spot', 'With A♦ 8♦ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♣ 7♠ 2♥','K♦ 7♦ 2♣']::text[], 'K♦ 7♦ 2♣', NULL),
(6, 1, 'Solve A Pot-Odds Quiz', 'A Call Costs 20 Chips. The Final Pot Including Your Call Is 80. Ignoring Rake, Which Equity Breaks Even?', ARRAY['25%','40%']::text[], '25%', NULL),
(6, 2, 'Annotate A Sample Hand', 'Write One Observation About A Paired Flop That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(7, 0, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['9♥ 9♦ K♣','9♥ K♦ 2♣']::text[], '9♥ 9♦ K♣', NULL),
(7, 1, 'Finish A Practice Drill', 'In Heads-Up Hold’em, Who Acts Last After The Flop?', ARRAY['The Big Blind','The Button']::text[], 'The Button', 'training'),
(7, 2, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Clubs. Which Holding Can Make A Flush?', ARRAY['A♠ 2♥','A♣ 2♠']::text[], 'A♣ 2♠', NULL),
(8, 0, 'Finish A Lesson Checkpoint', 'How Many Community Cards Are Dealt On The Hold’em Flop?', ARRAY['Three','Two']::text[], 'Three', 'training'),
(8, 1, 'Rank A Sample Hand', 'Which Hand Is Stronger In Standard High Poker?', ARRAY['A Full House','Four Of A Kind']::text[], 'Four Of A Kind', NULL),
(8, 2, 'Answer A Free Trivia Question', 'Which Term Means Three Cards Of One Rank And Two Of Another?', ARRAY['Full House','Straight Flush']::text[], 'Full House', 'trivia'),
(9, 0, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(9, 1, 'Complete A Sandbox Spot', 'With A♦ 8♦ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♣ 7♠ 2♥','K♦ 7♦ 2♣']::text[], 'K♦ 7♦ 2♣', NULL),
(9, 2, 'Solve A Pot-Odds Quiz', 'A Call Costs 5 Chips. The Final Pot Including Your Call Is 20. Ignoring Rake, Which Equity Breaks Even?', ARRAY['25%','40%']::text[], '25%', NULL),
(10, 0, 'Choose A Preflop Line', 'Which Notation Describes A Pocket Pair?', ARRAY['87s','88']::text[], '88', 'training'),
(10, 1, 'Identify The Best Hand', 'What Is The Best Five-Card Hand On The Board 8♥ 8♦ 8♣ Q♥ Q♦?', ARRAY['Full House','Three Of A Kind']::text[], 'Full House', NULL),
(10, 2, 'Finish A Practice Drill', 'In Heads-Up Hold’em, Who Acts Last After The Flop?', ARRAY['The Big Blind','The Button']::text[], 'The Button', 'training'),
(11, 0, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['4♥ 4♦ 8♣','4♥ 8♦ 2♣']::text[], '4♥ 4♦ 8♣', NULL),
(11, 1, 'Finish A Lesson Checkpoint', 'How Many Community Cards Are Dealt On The Hold’em Flop?', ARRAY['Three','Two']::text[], 'Three', 'training'),
(11, 2, 'Record A Sample Hand Read', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(12, 0, 'Solve A Pot-Odds Quiz', 'A Call Costs 25 Chips. The Final Pot Including Your Call Is 50. Ignoring Rake, Which Equity Breaks Even?', ARRAY['33%','50%']::text[], '50%', NULL),
(12, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Clubs. Which Holding Can Make A Flush?', ARRAY['A♠ 2♥','A♣ 2♠']::text[], 'A♣ 2♠', NULL),
(12, 2, 'Rank A Sample Hand', 'Which Made Hand Outranks A Straight?', ARRAY['A Flush','Two Pair']::text[], 'A Flush', NULL),
(13, 0, 'Finish A Practice Drill', 'What Is A Check When No Bet Is Outstanding?', ARRAY['Fold The Hand','Pass The Action Without Wagering']::text[], 'Pass The Action Without Wagering', 'training'),
(13, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Diamonds. Which Holding Can Make A Flush?', ARRAY['A♣ 2♠','A♦ 2♣']::text[], 'A♦ 2♣', NULL),
(13, 2, 'Choose A Preflop Line', 'What Does The Final Letter In QJo Mean?', ARRAY['Offsuit','Open-Ended']::text[], 'Offsuit', 'training'),
(14, 0, 'Complete A Sandbox Spot', 'With A♦ 8♦ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♣ 7♠ 2♥','K♦ 7♦ 2♣']::text[], 'K♦ 7♦ 2♣', NULL),
(14, 1, 'Annotate A Sample Hand', 'Write One Observation About A Two-Tone Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(14, 2, 'Identify The Best Hand', 'What Is The Best Five-Card Hand On The Board A♠ A♥ A♦ 7♠ 7♥?', ARRAY['Full House','Three Of A Kind']::text[], 'Full House', NULL),
(15, 0, 'Choose A Preflop Line', 'What Does The Final Letter In QJo Mean?', ARRAY['Offsuit','Open-Ended']::text[], 'Offsuit', 'training'),
(15, 1, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['T♠ A♥ 2♦','T♠ T♥ A♦']::text[], 'T♠ T♥ A♦', NULL),
(15, 2, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(16, 0, 'Annotate A Sample Hand', 'Write One Observation About A Paired Flop That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(16, 1, 'Finish A Practice Drill', 'What Is A Check When No Bet Is Outstanding?', ARRAY['Fold The Hand','Pass The Action Without Wagering']::text[], 'Pass The Action Without Wagering', 'training'),
(16, 2, 'Complete A Sandbox Spot', 'With A♦ 8♦ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♣ 7♠ 2♥','K♦ 7♦ 2♣']::text[], 'K♦ 7♦ 2♣', NULL),
(17, 0, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['K♣ 6♠ 2♥','K♣ K♠ 6♥']::text[], 'K♣ K♠ 6♥', NULL),
(17, 1, 'Complete A Sandbox Spot', 'With A♦ 8♦ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♣ 7♠ 2♥','K♦ 7♦ 2♣']::text[], 'K♦ 7♦ 2♣', NULL),
(17, 2, 'Annotate A Sample Hand', 'Write One Observation About A Two-Tone Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(18, 0, 'Annotate A Sample Hand', 'Write One Observation About A Four-To-A-Straight River That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(18, 1, 'Choose A Preflop Line', 'What Does The Final Letter In QJo Mean?', ARRAY['Offsuit','Open-Ended']::text[], 'Offsuit', 'training'),
(18, 2, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Spades. Which Holding Can Make A Flush?', ARRAY['A♠ 2♥','A♥ 2♦']::text[], 'A♠ 2♥', NULL),
(19, 0, 'Finish A Lesson Checkpoint', 'Which Street Follows The Turn?', ARRAY['The Flop','The River']::text[], 'The River', 'training'),
(19, 1, 'Choose A Preflop Line', 'Which Shorthand Describes Ace-King Suited?', ARRAY['AKo','AKs']::text[], 'AKs', 'training'),
(19, 2, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(20, 0, 'Choose A Preflop Line', 'Which Shorthand Describes Ace-King Suited?', ARRAY['AKo','AKs']::text[], 'AKs', 'training'),
(20, 1, 'Finish A Lesson Checkpoint', 'How Many Community Cards Are On A Complete Hold’em Board?', ARRAY['Five','Six']::text[], 'Five', 'training'),
(20, 2, 'Rank A Sample Hand', 'Which Made Hand Outranks A Straight?', ARRAY['A Flush','Two Pair']::text[], 'A Flush', NULL),
(21, 0, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(21, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Diamonds. Which Holding Can Make A Flush?', ARRAY['A♣ 2♠','A♦ 2♣']::text[], 'A♦ 2♣', NULL),
(21, 2, 'Record A Sample Hand Read', 'Write One Observation About A Two-Tone Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(22, 0, 'Solve A Pot-Odds Quiz', 'A Call Costs 25 Chips. The Final Pot Including Your Call Is 125. Ignoring Rake, Which Equity Breaks Even?', ARRAY['20%','25%']::text[], '20%', NULL),
(22, 1, 'Identify The Best Hand', 'What Is The Best Five-Card Hand On The Board 4♥ 4♦ 4♣ 8♥ 8♦?', ARRAY['Full House','Three Of A Kind']::text[], 'Full House', NULL),
(22, 2, 'Annotate A Sample Hand', 'Write One Observation About A Paired Flop That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(23, 0, 'Complete A Sandbox Spot', 'With A♥ 8♥ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♥ 7♥ 2♦','K♦ 7♣ 2♠']::text[], 'K♥ 7♥ 2♦', NULL),
(23, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Spades. Which Holding Can Make A Flush?', ARRAY['A♠ 2♥','A♥ 2♦']::text[], 'A♠ 2♥', NULL),
(23, 2, 'Solve A Pot-Odds Quiz', 'A Call Costs 20 Chips. The Final Pot Including Your Call Is 200. Ignoring Rake, Which Equity Breaks Even?', ARRAY['10%','20%']::text[], '10%', NULL),
(24, 0, 'Finish A Practice Drill', 'In Heads-Up Hold’em, Who Acts Last After The Flop?', ARRAY['The Big Blind','The Button']::text[], 'The Button', 'training'),
(24, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Clubs. Which Holding Can Make A Flush?', ARRAY['A♠ 2♥','A♣ 2♠']::text[], 'A♣ 2♠', NULL),
(24, 2, 'Annotate A Sample Hand', 'Write One Observation About A Four-To-A-Straight River That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(25, 0, 'Record A Sample Hand Read', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(25, 1, 'Finish A Lesson Checkpoint', 'How Many Hole Cards Are Dealt To Each Hold’em Player?', ARRAY['Four','Two']::text[], 'Two', 'training'),
(25, 2, 'Choose A Preflop Line', 'What Does The Final Letter In QJo Mean?', ARRAY['Offsuit','Open-Ended']::text[], 'Offsuit', 'training'),
(26, 0, 'Solve A Pot-Odds Quiz', 'A Call Costs 15 Chips. The Final Pot Including Your Call Is 75. Ignoring Rake, Which Equity Breaks Even?', ARRAY['20%','25%']::text[], '20%', NULL),
(26, 1, 'Review A Marked Hand And Answer Its Prompt', 'The Sample Hold’em River Board Has Four Hearts. Which Holding Can Make A Flush?', ARRAY['A♥ 2♦','A♦ 2♣']::text[], 'A♥ 2♦', NULL),
(26, 2, 'Finish A Practice Drill', 'In Heads-Up Hold’em, Who Acts Last After The Flop?', ARRAY['The Big Blind','The Button']::text[], 'The Button', 'training'),
(27, 0, 'Complete A Sandbox Spot', 'With A♥ 8♥ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♥ 7♥ 2♦','K♦ 7♣ 2♠']::text[], 'K♥ 7♥ 2♦', NULL),
(27, 1, 'Solve A Board-Reading Puzzle', 'Which Sample Flop Contains A Pair?', ARRAY['6♠ 6♥ T♦','6♠ T♥ 2♦']::text[], '6♠ 6♥ T♦', NULL),
(27, 2, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(28, 0, 'Complete A Sandbox Spot', 'With A♠ 8♠ In Hold’em, Which Flop Gives You A Direct Flush Draw?', ARRAY['K♠ 7♠ 2♥','K♥ 7♦ 2♣']::text[], 'K♠ 7♠ 2♥', NULL),
(28, 1, 'Annotate A Sample Hand', 'Write One Observation About A Three-Flush Turn That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL),
(28, 2, 'Record A Sample Hand Read', 'Write One Observation About A Four-To-A-Straight River That You Would Save In Your Hand Review.', ARRAY[]::text[], NULL, NULL);
CREATE TABLE smarter_private.daily_v1_notes (
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 item text NOT NULL REFERENCES smarter_private.daily_v1_items(id), body text NOT NULL CHECK(length(body)<=4000),
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,item)
);
CREATE FUNCTION smarter_private.daily_v1_item_slot(k text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN k IN ('arena-midnight','arena-blue','arena-cobalt','arena-ice','cosmetic-midnightdeck','cosmetic-bluesteeldeck') THEN 'deck'
 WHEN k IN ('arena-steel','arena-carbon') THEN 'felt' WHEN k IN ('arena-royal','arena-sapphire') THEN 'dealer'
 WHEN k IN ('arena-layout','arena-board') THEN 'layout' WHEN k LIKE 'shelf-%' THEN 'cabinet'
 WHEN k IN ('cosmetic-profilepin','cosmetic-positionpin') THEN 'pin' WHEN k IN ('cosmetic-positioncover','cosmetic-replaycover') THEN 'cover'
 WHEN k='cosmetic-rivercrest' THEN 'badge' WHEN k='cosmetic-crownframe' THEN 'frame' END;
$$;
-- All Private Functions Are Called From The Authenticated RPC Or From The Existing Issuer.
CREATE FUNCTION smarter_private.daily_v1_uses_program(u uuid,d date) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT FROM smarter_private.daily_v1_rollout r JOIN public.profiles p ON p.id=u JOIN auth.users au ON au.id=p.id
  WHERE r.mode IN('active','paused') AND d>=r.starts_on AND NOT coalesce(p.is_horse,false)
  AND NOT coalesce(au.is_anonymous,false) AND au.deleted_at IS NULL AND coalesce(au.banned_until,'-infinity')<=now()
  AND NOT public.fn_ca_is_cert_account(u) AND NOT public.fn_ca_is_fixture_account(u));
$$;
CREATE FUNCTION smarter_private.daily_v1_previous_dates(u uuid,l text,cut date) RETURNS TABLE(earned_date date)
LANGUAGE plpgsql STABLE SET search_path='' AS $$
BEGIN
 IF l='hub' THEN
  RETURN QUERY SELECT DISTINCT (t.created_at AT TIME ZONE 'America/Chicago')::date FROM public.diamond_transactions t
  WHERE t.user_id=u AND t.transaction_type='daily_login' AND t.amount>0 AND t.created_at<cut::timestamp AT TIME ZONE 'America/Chicago';
 ELSIF l='arena' THEN
  RETURN QUERY SELECT a.bonus_date FROM public.ca_daily_bonus_days a WHERE a.user_id=u AND a.bonus_date<cut AND a.first_claimed_at IS NOT NULL;
 ELSE
  RETURN QUERY SELECT (a.completed_at AT TIME ZONE 'America/Chicago')::date FROM public.user_daily_challenges a WHERE
   a.user_id=u AND a.tier_snapshot='daily' AND a.completed AND a.completed_at<cut::timestamp AT TIME ZONE 'America/Chicago'
   GROUP BY 1 HAVING count(DISTINCT a.challenge_id)>=2;
 END IF;
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_next_day(u uuid,l text) RETURNS integer LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE last_number integer;
BEGIN
 SELECT max(j.ordinal) INTO last_number FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane=l;
 IF last_number IS NULL THEN SELECT CASE l WHEN 'hub' THEN m.hub_baseline WHEN 'arena' THEN m.arena_baseline ELSE m.missions_baseline END
  INTO last_number FROM smarter_private.daily_v1_members m WHERE m.user_id=u; END IF;
 IF last_number IS NULL THEN SELECT count(*) INTO last_number FROM smarter_private.daily_v1_previous_dates(u,l,(SELECT starts_on FROM smarter_private.daily_v1_rollout)); END IF;
 RETURN least(2147483647::bigint,last_number::bigint+1)::integer;
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_recognition(l text,n integer) RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path='' AS $$
 SELECT CASE WHEN n IN(30,60,100,365) OR (n>365 AND n%365=0)
 THEN ARRAY[l||'-record-'||least(n,730)] ELSE ARRAY[]::text[] END;
$$;
CREATE FUNCTION smarter_private.daily_v1_available(u uuid,k text) RETURNS boolean LANGUAGE sql STABLE
SET search_path='' AS $$
 SELECT CASE
   WHEN i.feature IS NOT NULL THEN
     (SELECT COALESCE(sum(f.uses_remaining),0) FROM public.feature_purchases f WHERE f.user_id=u
       AND f.feature=i.feature AND f.source='daily_bonus' AND (f.expires_at IS NULL OR f.expires_at>now()))
       + i.quantity <= i.inventory_cap
   WHEN i.kind='Cabinet Display' THEN true
   ELSE NOT EXISTS (
     SELECT 1 FROM smarter_private.daily_v1_ownership o JOIN smarter_private.daily_v1_items held ON held.id=o.item
     WHERE o.user_id=u AND (o.item=i.id OR (i.duration_hours IS NOT NULL
        AND held.kind='Permanent Cosmetic' AND held.art=i.art)) AND
       (o.duration_hours IS NULL OR COALESCE(o.active_until,o.activate_by)>now()))
 END FROM smarter_private.daily_v1_items i WHERE i.id=k;
$$;
CREATE FUNCTION smarter_private.daily_v1_options(u uuid,l text,n integer) RETURNS text[] LANGUAGE plpgsql STABLE
SET search_path='' AS $$
DECLARE src text[]; result text[];
BEGIN
 SELECT CASE WHEN l='arena' THEN s.arena ELSE s.hub END INTO src FROM smarter_private.daily_v1_schedule s WHERE slot=1+(n-1)%28;
 IF l NOT IN ('arena','hub') OR cardinality(src)=0 THEN RETURN '{}'; END IF;
 SELECT array_agg(k ORDER BY pos) INTO result FROM unnest(src) WITH ORDINALITY AS a(k,pos)
  WHERE smarter_private.daily_v1_available(u,k);
 IF cardinality(result)>0 THEN RETURN result; END IF;
 SELECT array_agg(id ORDER BY id) INTO result FROM
  (SELECT id FROM smarter_private.daily_v1_items WHERE kind='Permanent Cosmetic' AND smarter_private.daily_v1_available(u,id) ORDER BY id LIMIT 2) rest;
 RETURN COALESCE(result,ARRAY['shelf-shelfgrid','shelf-shelfgallery']);
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_add_item(u uuid,k text,d date) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path='' AS $$
DECLARE i smarter_private.daily_v1_items;
BEGIN
 SELECT * INTO STRICT i FROM smarter_private.daily_v1_items WHERE id=k;
 IF i.feature IS NOT NULL THEN
   INSERT INTO public.feature_purchases(user_id,feature,cost,usage_type,uses_remaining,expires_at,source)
    VALUES(u,i.feature,0,'per_use',i.quantity,now()+interval '7 days','daily_bonus');
 END IF;
 INSERT INTO smarter_private.daily_v1_ownership(user_id,item,earned_on,duration_hours,activate_by)
 VALUES(u,k,d,i.duration_hours,CASE WHEN i.duration_hours IS NOT NULL THEN now()+interval '7 days' END)
 ON CONFLICT DO NOTHING;
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_day_json(j smarter_private.daily_v1_days) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT jsonb_build_object('date',j.reward_date,'day',j.ordinal,'lane',j.lane,'items',j.items,'diamonds',j.diamonds,'choicePending',j.choice_pending,'fundingReason',j.funding_reason);
$$;
CREATE FUNCTION smarter_private.daily_v1_wallet_has_room(u uuid,d date) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 WITH wallet AS (
  SELECT coalesce(p.is_vip,false) AND (coalesce(p.vip_tier,'')='lifetime' OR p.vip_expires_at>now()) AS vip
   FROM public.profiles p WHERE p.id=u
 ), used AS (
  SELECT coalesce(sum(t.amount) FILTER (WHERE t.created_at>=d::timestamp AT TIME ZONE 'America/Chicago'),0) daily,
         coalesce(sum(t.amount),0) monthly
  FROM public.diamond_transactions t JOIN public.diamond_reward_catalog c ON c.action_key=t.transaction_type
  WHERE t.user_id=u AND t.amount>0 AND c.counts_toward_daily_cap
    AND t.created_at>=date_trunc('month',d::timestamp) AT TIME ZONE 'America/Chicago'
    AND t.created_at<(d+1)::timestamp AT TIME ZONE 'America/Chicago'
 )
 SELECT used.daily+4<=CASE WHEN wallet.vip IS TRUE THEN 150 ELSE 110 END AND
        used.monthly+4<=CASE WHEN wallet.vip IS TRUE THEN 4500 ELSE 3300 END FROM wallet,used;
$$;
CREATE FUNCTION smarter_private.daily_v1_status(u uuid,l text,d date) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path='' AS $$
DECLARE j smarter_private.daily_v1_days; n int; s int; room7 int; room30 int; hist jsonb; offered text[]; roster boolean;
BEGIN
 SELECT * INTO j FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=l AND reward_date=d;
 n:=COALESCE(j.ordinal,smarter_private.daily_v1_next_day(u,l)); s:=1+(n-1)%28;
 SELECT greatest(0,12-COALESCE(sum(diamonds) FILTER (WHERE reward_date>=d-6),0)),
        greatest(0,48-COALESCE(sum(diamonds),0)) INTO room7,room30
 FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date BETWEEN d-29 AND d;
 SELECT coalesce(jsonb_agg(smarter_private.daily_v1_day_json(recent) ORDER BY recent.reward_date DESC),'[]') INTO hist
 FROM (SELECT j2.* FROM smarter_private.daily_v1_days j2 WHERE j2.user_id=u AND j2.lane=l ORDER BY j2.reward_date DESC LIMIT 28) recent;
 offered:=CASE WHEN l='hub' AND (j.user_id IS NULL OR j.choice_pending)
                      OR l='arena' AND j.user_id IS NULL THEN smarter_private.daily_v1_options(u,l,n) ELSE '{}'::text[] END;
 roster:=l<>'arena' OR EXISTS(SELECT 1 FROM public.club_members m WHERE m.user_id=u AND coalesce(m.is_active,true)
                                             AND m.departed_at IS NULL AND coalesce(m.status,'active')='active');
 RETURN jsonb_build_object(
  'program','daily_v1','ok',true,'lane',l,'date',d,'resetAt',((d+1)::timestamp AT TIME ZONE 'America/Chicago'),
  'eligible',roster,'day',n,'slot',s,'chapter',((n-1)/28)+1,'claimed',j.user_id IS NOT NULL,
  'receipt',CASE WHEN j.user_id IS NOT NULL THEN smarter_private.daily_v1_day_json(j) END,
  'choices',offered,'history',hist,'recognition',smarter_private.daily_v1_recognition(l,n),
  'choicePending',coalesce(j.choice_pending,false),'shownToday',EXISTS(SELECT FROM smarter_private.daily_v1_shown WHERE user_id=u AND reward_date=d),
  'owned',(SELECT coalesce(jsonb_agg(id ORDER BY id),'[]') FROM (SELECT DISTINCT item id FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u
      AND (o.duration_hours IS NULL OR coalesce(o.active_until,o.activate_by)>now())) a),
  'notes',(SELECT coalesce(jsonb_object_agg(item,body),'{}') FROM smarter_private.daily_v1_notes no WHERE no.user_id=u),
  'entitlements',(SELECT coalesce(jsonb_agg(jsonb_build_object('item',o.item,'earnedOn',o.earned_on,'activateBy',o.activate_by,'expiresAt',o.active_until,'equippedAt',o.equipped_at) ORDER BY o.earned_on DESC),'[]') FROM (SELECT DISTINCT ON (ow.item) ow.* FROM smarter_private.daily_v1_ownership ow WHERE ow.user_id=u ORDER BY ow.item,ow.earned_on DESC) o WHERE (o.duration_hours IS NOT NULL OR o.item LIKE 'arena-%' OR o.item LIKE 'cosmetic-%' OR o.item LIKE 'mission-%' OR o.item LIKE 'shelf-%')),
  'equipped',(SELECT coalesce(jsonb_agg(jsonb_build_object('item',o.item,'catalogSlot',smarter_private.daily_v1_item_slot(o.item),'expiresAt',o.active_until,'equippedAt',o.equipped_at) ORDER BY o.equipped_at DESC),'[]')
    FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND (o.active_until IS NULL OR o.active_until>now())),
  'pendingChoices',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',p.reward_date,'day',p.ordinal,'choices',smarter_private.daily_v1_options(u,'hub',p.ordinal)) ORDER BY p.reward_date),'[]')
     FROM smarter_private.daily_v1_days p WHERE p.user_id=u AND p.lane='hub' AND p.choice_pending),
  'funded',smarter_private.daily_v1_wallet_has_room(u,d) AND room7>=4 AND room30>=4 AND coalesce(j.diamonds,0)=0 AND (SELECT mode='active' FROM smarter_private.daily_v1_rollout)
      AND NOT EXISTS(SELECT FROM public.ca_payout_freeze f WHERE f.scope='diamond_issuance' AND f.cleared_at IS NULL),
  'diamonds',coalesce(j.diamonds,0),'remaining7',room7,'remaining30',room30,
  'tasks',CASE WHEN l='missions' THEN (SELECT jsonb_agg(jsonb_build_object('index',t.n,'title',t.title,'prompt',t.prompt,
     'options',t.options,'kind',CASE WHEN t.correct IS NULL THEN 'note' ELSE 'choice' END,
     'completed',a.objective IS NOT NULL,'source',a.owner) ORDER BY t.n) FROM smarter_private.daily_v1_tasks t
     LEFT JOIN smarter_private.daily_v1_answers a ON a.user_id=u AND a.reward_date=d AND a.objective=t.n WHERE t.slot=s)
     ELSE '[]'::jsonb END);
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_initialize_member(u uuid) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE cut date; counts integer[]:='{}'; l text; rec record; grants text[]; k text;
BEGIN
 IF EXISTS(SELECT FROM smarter_private.daily_v1_members m WHERE m.user_id=u) THEN RETURN; END IF;
 SELECT starts_on INTO cut FROM smarter_private.daily_v1_rollout;
 FOREACH l IN ARRAY ARRAY['hub','arena','missions'] LOOP
  counts:=array_append(counts,(SELECT count(*)::integer FROM smarter_private.daily_v1_previous_dates(u,l,cut)));
 END LOOP;
 INSERT INTO smarter_private.daily_v1_members VALUES(u,cut,counts[1],counts[2],counts[3]);
 -- Restore Earned Stamps And Noncurrency Recognition From Dated Evidence. Historical Wallet Credits,
 -- Consumables, And Spins Remain With Their Original Receipts; Nothing Here Calls An Economic Issuer.
 FOREACH l IN ARRAY ARRAY['hub','arena','missions'] LOOP
  FOR rec IN SELECT h.earned_date,row_number() OVER(ORDER BY h.earned_date)::integer AS n FROM smarter_private.daily_v1_previous_dates(u,l,cut) h LOOP
   grants:=smarter_private.daily_v1_recognition(l,rec.n);
   IF l='hub' AND rec.n<=28 THEN grants:=array_append(grants,'stamp-'||rec.n); END IF;
   IF l='missions' AND rec.n IN(7,14,21,28) THEN grants:=array_append(grants,CASE rec.n WHEN 7 THEN 'mission-missionace' WHEN 14 THEN 'mission-analyst' WHEN 21 THEN 'mission-studypack' ELSE 'mission-worksheet' END); END IF;
   FOREACH k IN ARRAY grants LOOP PERFORM smarter_private.daily_v1_add_item(u,k,rec.earned_date); END LOOP;
  END LOOP;
 END LOOP;
END;
$$;
CREATE FUNCTION smarter_private.daily_v1_settle_missions(u uuid,d date,n integer) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path='' AS $$
DECLARE verified int; unpaid int; k text; awards text[]:=ARRAY['mission-seal']; result jsonb; refusal text;
BEGIN
 SELECT count(*), count(*) FILTER (WHERE owner='daily_v1') INTO verified,unpaid FROM smarter_private.daily_v1_answers
 WHERE user_id=u AND reward_date=d;
 IF verified<2 THEN RETURN; END IF;
 IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d) THEN
  k:=CASE n WHEN 7 THEN 'mission-missionace' WHEN 14 THEN 'mission-analyst' WHEN 21 THEN 'mission-studypack' WHEN 28 THEN 'mission-worksheet' END;
  IF k IS NOT NULL THEN awards:=array_append(awards,k); END IF;
  awards:=awards || smarter_private.daily_v1_recognition('missions',n);
  INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES(u,'missions',d,n,awards);
  FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
 END IF;
 IF unpaid<2 OR EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d AND diamonds=4) THEN RETURN; END IF;
 IF EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date BETWEEN d-29 AND d
    HAVING coalesce(sum(diamonds) FILTER(WHERE reward_date>=d-6),0)>=12 OR coalesce(sum(diamonds),0)>=48) THEN
   UPDATE smarter_private.daily_v1_days SET funding_reason='rolling_cap' WHERE user_id=u AND lane='missions' AND reward_date=d; RETURN;
 END IF;
 -- A Partial Platform Allowance Cannot Produce A Partial Award. The Inner Subtransaction Rolls Back All Issuer Writes.
 BEGIN
  result:=public.award_diamonds_v2(u,'daily_v1_mission','challenge_claim:daily_v1_mission:'||u||':'||d,NULL,
                                  jsonb_build_object('_source','sp_daily_rewards_v1'));
  IF coalesce((result->>'success')::boolean,false) AND (result->>'awarded')::integer=4 THEN
   UPDATE smarter_private.daily_v1_days SET diamonds=4,items=array_append(items,'mission-diamonds'),funding_reason='funded'
   WHERE user_id=u AND lane='missions' AND reward_date=d;
  ELSIF coalesce((result->>'success')::boolean,false) THEN
   RAISE EXCEPTION USING ERRCODE='P0404',MESSAGE='Partial Allowance';
  ELSE
   refusal:=coalesce(result->>'reason','issuer_unavailable');
   UPDATE smarter_private.daily_v1_days SET funding_reason=refusal WHERE user_id=u AND lane='missions' AND reward_date=d;
  END IF;
 EXCEPTION WHEN SQLSTATE 'P0407' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='accounting_limit' WHERE user_id=u AND lane='missions' AND reward_date=d;
 WHEN SQLSTATE 'P0404' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='insufficient_allowance' WHERE user_id=u AND lane='missions' AND reward_date=d;
 END;
END;
$$;
CREATE FUNCTION public.sp_daily_rewards_v1(
 p_lane text,p_action text DEFAULT 'status',p_day date DEFAULT NULL,p_item text DEFAULT NULL,
 p_objective integer DEFAULT NULL,p_answer text DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; j smarter_private.daily_v1_days;
 n int; s int; opts text[]; awards text[]:='{}'; k text; q smarter_private.daily_v1_tasks; added integer:=0;
 accepted boolean:=false; can_show boolean:=false; new_visit boolean:=false; enabled boolean; available boolean; itemslot text;
 instance smarter_private.daily_v1_ownership; detail jsonb; err text; current_day date;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign In To View Daily Rewards' USING ERRCODE='28000'; END IF;
 IF p_lane IS NULL OR p_lane NOT IN ('hub','arena','missions') OR p_action IS NULL OR p_action NOT IN ('status','visit','claim','answer','shown','equip','save_note','history','sync','collection','legacy') THEN
  RAISE EXCEPTION 'Unknown Reward Action' USING ERRCODE='22023'; END IF;
 IF NOT smarter_private.daily_v1_uses_program(u,d) THEN
  RETURN jsonb_build_object('program','legacy','ok',true);
 END IF;
 SELECT mode='active' INTO enabled FROM smarter_private.daily_v1_rollout;
 IF p_action IN ('status','history','collection','legacy') THEN
   detail:=smarter_private.daily_v1_status(u,p_lane,d);
   IF p_action='history' AND p_day IS NOT NULL THEN
    detail:=detail||jsonb_build_object('history',(SELECT coalesce(jsonb_agg(smarter_private.daily_v1_day_json(h) ORDER BY h.reward_date DESC),'[]')
      FROM (SELECT * FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=p_lane AND reward_date<p_day ORDER BY reward_date DESC LIMIT 28) h));
   END IF;
   IF p_action='legacy' AND p_lane='arena' THEN
    detail:=detail||jsonb_build_object('legacyHistory',(
      WITH dates AS (SELECT DISTINCT r.bonus_date FROM public.ca_daily_bonus_claims r WHERE r.user_id=u
        AND (p_day IS NULL OR r.bonus_date<p_day) ORDER BY r.bonus_date DESC LIMIT 28)
      SELECT coalesce(jsonb_agg(jsonb_build_object('date',r.bonus_date,'slot',r.slot,'streak',r.result->'streak',
        'tile',r.tile-'mystery','granted',r.granted,'revealed',r.result->'revealed','claimedAt',r.created_at)
        ORDER BY r.bonus_date DESC,r.slot),'[]') FROM public.ca_daily_bonus_claims r JOIN dates ON dates.bonus_date=r.bonus_date WHERE r.user_id=u),
     'legacyTickets',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'date',t.bonus_date,'streak',t.streak,
       'entryDiamonds',t.entry_diamonds,'redeemedAt',t.redeemed_at) ORDER BY t.bonus_date DESC),'[]')
       FROM public.diamond_bonus_spin_tickets t WHERE t.user_id=u AND t.redeemed_at IS NULL));
   ELSIF p_action='legacy' AND p_lane='hub' THEN
    detail:=detail||jsonb_build_object('legacyHistory',(WITH dates AS (
      SELECT DISTINCT (t.created_at AT TIME ZONE 'America/Chicago')::date AS reward_day FROM public.diamond_transactions t
       WHERE t.user_id=u AND t.transaction_type='daily_login' AND t.amount>0 AND
        (p_day IS NULL OR t.created_at<p_day::timestamp AT TIME ZONE 'America/Chicago') ORDER BY reward_day DESC LIMIT 28)
      SELECT coalesce(jsonb_agg(jsonb_build_object('date',dts.reward_day,'diamonds',t.amount,'kind',t.transaction_type,
       'reference',t.reference_id,'claimedAt',t.created_at) ORDER BY t.created_at DESC),'[]')
       FROM public.diamond_transactions t JOIN dates dts ON (t.created_at AT TIME ZONE 'America/Chicago')::date=dts.reward_day
       WHERE t.user_id=u AND t.transaction_type='daily_login' AND t.amount>0));
   END IF;
   RETURN detail;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
 IF (now() AT TIME ZONE 'America/Chicago')::date<>d THEN d:=(now() AT TIME ZONE 'America/Chicago')::date; END IF;
 IF NOT enabled THEN RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','program_paused'); END IF;
 IF p_lane='arena' AND NOT EXISTS(SELECT FROM public.club_members m WHERE m.user_id=u AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL) THEN
  RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','club_membership_required'); END IF;
 PERFORM smarter_private.daily_v1_initialize_member(u);
 current_day:=CASE WHEN p_lane='hub' AND p_action='claim' THEN p_day ELSE d END;
 IF p_action IN ('claim','answer') AND (p_day IS NULL OR p_day>d OR (p_day<>d AND NOT (p_lane='hub' AND p_action='claim'))) THEN
   RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','reward_date_changed'); END IF;
 SELECT * INTO j FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=p_lane AND reward_date=current_day;
 n:=coalesce(j.ordinal,smarter_private.daily_v1_next_day(u,p_lane)); s:=1+(n-1)%28;
 IF j.user_id IS NULL AND n=2147483647 AND EXISTS(SELECT FROM smarter_private.daily_v1_days r WHERE r.user_id=u AND r.lane=p_lane AND r.ordinal=n) THEN
   RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','track_count_limit'); END IF;
 IF p_action='visit' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN
   awards:=ARRAY['stamp-'||s]||smarter_private.daily_v1_recognition('hub',n);
   INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,choice_pending)
    VALUES(u,'hub',d,n,awards,s%7=0);
   FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
   new_visit:=true;
  END IF;
 ELSIF p_action='shown' AND p_lane='arena' THEN
   INSERT INTO smarter_private.daily_v1_shown VALUES(u,d) ON CONFLICT DO NOTHING; GET DIAGNOSTICS added=ROW_COUNT; can_show:=added=1;
 ELSIF p_action='claim' AND p_lane='arena' THEN
  IF j.user_id IS NULL THEN
   opts:=smarter_private.daily_v1_options(u,'arena',n);
   IF NOT coalesce(p_item=ANY(opts),false) THEN err:='choice_changed';
   ELSE
    awards:=ARRAY[p_item]||smarter_private.daily_v1_recognition('arena',n);
    INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES(u,'arena',d,n,awards);
    FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
    IF p_item LIKE 'shelf-%' THEN
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)='cabinet';
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=d;
    END IF;
   END IF;
  END IF;
 ELSIF p_action='claim' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN err:='stamp_required';
  ELSIF j.choice_pending THEN
   opts:=smarter_private.daily_v1_options(u,'hub',n);
   IF NOT coalesce(p_item=ANY(opts),false) THEN err:='choice_changed';
   ELSE
    PERFORM smarter_private.daily_v1_add_item(u,p_item,current_day);
    IF p_item LIKE 'shelf-%' THEN
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)='cabinet';
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=current_day;
    END IF;
    UPDATE smarter_private.daily_v1_days SET items=array_append(items,p_item),choice_pending=false WHERE user_id=u AND lane='hub' AND reward_date=current_day;
   END IF;
  END IF;
 ELSIF p_action='sync' AND p_lane='missions' THEN
  -- Only Server-Owned Evidence Can Satisfy An External Objective. Its Original Product Retains Funding.
  -- Reserve Two Slots For Unpaid Board Activities, Even On A Day The Member Uses Both Other Products.
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.owner IN('training','trivia')) THEN
   INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref)
   SELECT u,d,t.n,t.owner,e.ref FROM smarter_private.daily_v1_tasks t
   JOIN LATERAL (
     SELECT a.first_attempt_id::text ref, a.recorded_at ts FROM public.training_streak_activity_days a
       WHERE t.owner='training' AND a.user_id=u AND a.activity_date=d AND a.recorded_at>= (d::timestamp AT TIME ZONE 'America/Chicago')
     UNION ALL
     SELECT a.session_id::text ref,a.completed_at ts FROM public.trivia_session_results a
       WHERE t.owner='trivia' AND a.user_id=u AND a.graded_total>0 AND a.answered>0
       AND a.completed_at>= (d::timestamp AT TIME ZONE 'America/Chicago') AND a.completed_at< ((d+1)::timestamp AT TIME ZONE 'America/Chicago')
   ) e ON true
   WHERE t.slot=s AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.objective=t.n)
   ORDER BY e.ts,t.n LIMIT 1 ON CONFLICT DO NOTHING;
  END IF;
  PERFORM smarter_private.daily_v1_settle_missions(u,d,n);
 ELSIF p_action='answer' AND p_lane='missions' THEN
  SELECT tasks.* INTO q FROM smarter_private.daily_v1_tasks AS tasks WHERE tasks.slot=s AND tasks.n=p_objective;
  IF q.slot IS NULL THEN err:='unknown_objective';
  ELSIF q.correct IS NOT NULL AND p_answer IS DISTINCT FROM q.correct THEN err:='incorrect_answer';
  ELSIF q.correct IS NULL AND (p_answer IS NULL OR length(trim(p_answer)) NOT BETWEEN 12 AND 1200 OR trim(p_answer) !~ '[[:alpha:]].*[[:space:]].*[[:alpha:]]') THEN err:='observation_too_short';
  ELSE
   INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref,annotation)
    VALUES(u,d,p_objective,'daily_v1',d||':'||p_objective,CASE WHEN q.correct IS NULL THEN trim(p_answer) END) ON CONFLICT DO NOTHING;
   PERFORM smarter_private.daily_v1_settle_missions(u,d,n); accepted:=true;
  END IF;
 ELSIF p_action='claim' AND p_lane='missions' THEN
   PERFORM smarter_private.daily_v1_settle_missions(u,d,n);
 ELSIF p_action='save_note' THEN
   IF p_answer IS NULL OR length(p_answer)>4000 OR p_item NOT IN ('mission-worksheet','mission-studypack','arena-bookmark','arena-pn','arena-on','arena-annotation','arena-session','arena-pack')
     OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=p_item) THEN err:='study_item_required';
   ELSE INSERT INTO smarter_private.daily_v1_notes(user_id,item,body) VALUES(u,p_item,p_answer)
      ON CONFLICT(user_id,item) DO UPDATE SET body=excluded.body,updated_at=now(); END IF;
 ELSIF p_action='equip' THEN
   itemslot:=smarter_private.daily_v1_item_slot(p_item);
   SELECT * INTO instance FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=p_item AND
    (o.duration_hours IS NULL OR coalesce(o.active_until,o.activate_by)>now()) ORDER BY o.earned_on DESC LIMIT 1 FOR UPDATE;
   IF itemslot IS NULL OR instance.user_id IS NULL THEN err:='item_unavailable';
   ELSIF instance.equipped_at IS NULL THEN
    UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)=itemslot;
    UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now(), active_until=CASE WHEN o.duration_hours IS NULL THEN NULL
      ELSE coalesce(o.active_until,now()+make_interval(hours=>o.duration_hours)) END
    WHERE o.user_id=instance.user_id AND o.item=instance.item AND o.earned_on=instance.earned_on;
   END IF;
 ELSE err:='invalid_lane_action'; END IF;
 detail:=smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('canShow',can_show,'newVisit',new_visit,'accepted',accepted);
 RETURN CASE WHEN err IS NULL THEN detail ELSE detail||jsonb_build_object('ok',false,'error',err) END;
END;
$$;
REVOKE ALL ON FUNCTION public.sp_daily_rewards_v1(text,text,date,text,integer,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sp_daily_rewards_v1(text,text,date,text,integer,text) TO authenticated;
INSERT INTO public.diamond_reward_catalog(action_key,diamonds,max_per_day,counts_toward_daily_cap,lifetime,category,active)
VALUES('daily_v1_mission',4,1,true,false,'challenge',true);
-- Edit The Installed Canonical Issuers In Place, Preserving Their Existing OIDs, Grants, And All Other Actions.
-- Fail Closed On An Unrecognized Upstream Body. Never Replace An Issuer With A Stale Copy From A Checkout.
DO $guard$
DECLARE def text; before_marker text; after_marker text;
BEGIN
 SELECT pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure) INTO def;
 before_marker:=$m$    v_metadata     := COALESCE(p_metadata, '{}'::jsonb);$m$;
 after_marker:=before_marker||$body$
    IF p_action_key='daily_login' AND smarter_private.daily_v1_uses_program(p_user_id,(now() AT TIME ZONE 'America/Chicago')::date) THEN
      RETURN jsonb_build_object('success',false,'awarded',0,'reason','passport_owns_attendance');
    END IF;
    IF p_action_key='daily_v1_mission' AND
      (p_metadata->>'_source' IS DISTINCT FROM 'sp_daily_rewards_v1'
       OR NOT smarter_private.daily_v1_uses_program(p_user_id,(now() AT TIME ZONE 'America/Chicago')::date)
       OR p_reference_id IS DISTINCT FROM 'challenge_claim:daily_v1_mission:'||p_user_id||':'||((now() AT TIME ZONE 'America/Chicago')::date)
       OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=p_user_id AND j.lane='missions' AND j.reward_date=(now() AT TIME ZONE 'America/Chicago')::date AND j.diamonds=0)
       OR 2>(SELECT count(*) FROM smarter_private.daily_v1_answers a WHERE a.user_id=p_user_id AND a.reward_date=(now() AT TIME ZONE 'America/Chicago')::date AND a.owner='daily_v1')) THEN
      RETURN jsonb_build_object('success',false,'awarded',0,'reason','verified_receipt_required');
    END IF;$body$;
 IF length(def)-length(replace(def,before_marker,''))<>length(before_marker) THEN RAISE EXCEPTION 'Review Current Diamond Issuer Before Publishing'; END IF;
 def:=replace(def,before_marker,after_marker);
 before_marker:='        v_requested := GREATEST(ROUND(v_requested * v_multiplier)::int, 1);';
 IF length(def)-length(replace(def,before_marker,''))<>length(before_marker) THEN RAISE EXCEPTION 'Review Current Multiplier Before Publishing'; END IF;
 EXECUTE replace(def,before_marker,'        IF p_action_key=''daily_v1_mission'' THEN v_multiplier:=1; END IF;'||chr(10)||before_marker);

 SELECT pg_get_functiondef('public.fn_ca_daily_bonus_eligibility(uuid)'::regprocedure) INTO def;
 before_marker:='BEGIN'||chr(10);
 IF length(def)-length(replace(def,before_marker,''))<>length(before_marker) THEN RAISE EXCEPTION 'Review Current Club Eligibility Before Publishing'; END IF;
 EXECUTE replace(def,before_marker,before_marker||$m$  IF smarter_private.daily_v1_uses_program(p_user_id,(now() AT TIME ZONE 'America/Chicago')::date) THEN
    RETURN 'daily_v1';
  END IF;
$m$);

 SELECT pg_get_functiondef('public.claim_daily_challenges(uuid,uuid[],uuid)'::regprocedure) INTO def;
 before_marker:='  IF p_request_id IS NULL THEN';
 IF length(def)-length(replace(def,before_marker,''))<>length(before_marker) THEN RAISE EXCEPTION 'Review Current Mission Claim Before Publishing'; END IF;
 EXECUTE replace(def,before_marker,$m$  IF smarter_private.daily_v1_uses_program(v_uid,(now() AT TIME ZONE 'America/Chicago')::date)
   AND EXISTS (SELECT 1 FROM public.user_daily_challenges dc CROSS JOIN smarter_private.daily_v1_rollout r
      WHERE dc.user_id=v_uid AND dc.id=ANY(p_challenge_row_ids) AND dc.tier_snapshot='daily'
      AND dc.assigned_date>=r.starts_on::text
      AND (dc.completed_at IS NULL OR dc.completed_at >= (r.starts_on::timestamp AT TIME ZONE 'America/Chicago'))) THEN
    RAISE EXCEPTION 'Use The Daily Mission Board For This Date' USING ERRCODE='P0405';
  END IF;
$m$||before_marker);
END;
$guard$;
ALTER TABLE smarter_private.daily_v1_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_ownership ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_shown ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_notes ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION smarter_private.daily_v1_rollout_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF OLD.starts_on IS NOT NULL AND OLD.starts_on<=(now() AT TIME ZONE 'America/Chicago')::date AND OLD.mode IN('active','paused')
  AND (NEW.starts_on IS DISTINCT FROM OLD.starts_on OR NEW.mode='staged') THEN RAISE EXCEPTION 'Pause New Issuance To Preserve Ownership Of Past Reward Dates'; END IF;
 IF NEW.mode='active' AND (OLD.mode='staged' OR NEW.starts_on IS DISTINCT FROM OLD.starts_on)
  AND NEW.starts_on<=(now() AT TIME ZONE 'America/Chicago')::date THEN RAISE EXCEPTION 'Choose The Next Whole Chicago Reward Date'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER daily_reward_scheduled_cutover BEFORE UPDATE ON smarter_private.daily_v1_rollout FOR EACH ROW EXECUTE FUNCTION smarter_private.daily_v1_rollout_guard();
CREATE VIEW smarter_private.daily_v1_release_status AS
SELECT mode,starts_on,(now() AT TIME ZONE 'America/Chicago')::date AS current_chicago_date,
 mode='active' AND starts_on<=(now() AT TIME ZONE 'America/Chicago')::date AS effective,
 (SELECT count(*) FROM smarter_private.daily_v1_members) AS initialized_members,
 (SELECT count(*) FROM smarter_private.daily_v1_days WHERE diamonds=4) AS funded_receipts
FROM smarter_private.daily_v1_rollout;
-- The Existing Profile API Enforces Privacy Before Calling This Projection.
CREATE FUNCTION public.sp_daily_public_profile_cosmetics_v1(p_user_id uuid) RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(array_agg(DISTINCT item ORDER BY item),'{}'::text[]) FROM smarter_private.daily_v1_ownership
 WHERE user_id=p_user_id AND equipped_at IS NOT NULL AND (active_until IS NULL OR active_until>now())
 AND item IN('cosmetic-rivercrest','cosmetic-crownframe','cosmetic-profilepin','cosmetic-positionpin');
$$;
REVOKE ALL ON FUNCTION public.sp_daily_public_profile_cosmetics_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sp_daily_public_profile_cosmetics_v1(uuid) TO service_role;

-- Keep Private Evidence And Mutation Helpers Under The Issuer's Ownership.
REVOKE ALL ON TABLE
  smarter_private.daily_v1_rollout,
  smarter_private.daily_v1_members,
  smarter_private.daily_v1_days,
  smarter_private.daily_v1_ownership,
  smarter_private.daily_v1_answers,
  smarter_private.daily_v1_shown,
  smarter_private.daily_v1_items,
  smarter_private.daily_v1_schedule,
  smarter_private.daily_v1_tasks,
  smarter_private.daily_v1_notes,
  smarter_private.daily_v1_release_status
FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION
  smarter_private.daily_v1_item_slot(text),
  smarter_private.daily_v1_uses_program(uuid,date),
  smarter_private.daily_v1_previous_dates(uuid,text,date),
  smarter_private.daily_v1_next_day(uuid,text),
  smarter_private.daily_v1_recognition(text,integer),
  smarter_private.daily_v1_available(uuid,text),
  smarter_private.daily_v1_options(uuid,text,integer),
  smarter_private.daily_v1_add_item(uuid,text,date),
  smarter_private.daily_v1_day_json(smarter_private.daily_v1_days),
  smarter_private.daily_v1_wallet_has_room(uuid,date),
  smarter_private.daily_v1_status(uuid,text,date),
  smarter_private.daily_v1_initialize_member(uuid),
  smarter_private.daily_v1_settle_missions(uuid,date,integer),
  smarter_private.daily_v1_rollout_guard()
FROM PUBLIC, anon, authenticated, service_role;

-- The Staged Journal Preserves Legacy Routing. The Probe Uses An Unregistered UUID And Unwinds Its Session Claim.
-- @probe-for: public.sp_daily_rewards_v1
DO $probe$
DECLARE subject uuid := gen_random_uuid(); result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', subject::text, true);
  result := public.sp_daily_rewards_v1('hub', 'status');
  IF result->>'program' IS DISTINCT FROM 'legacy' THEN RAISE EXCEPTION 'Expected Staged Legacy Routing'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.award_diamonds_v2
DO $probe$
DECLARE result jsonb;
BEGIN
  result := public.award_diamonds_v2(gen_random_uuid(), 'daily_v1_mission', 'unverified', NULL, '{}'::jsonb);
  IF result->>'reason' IS DISTINCT FROM 'verified_receipt_required' OR result->>'awarded' IS DISTINCT FROM '0'
    THEN RAISE EXCEPTION 'Unverified Missions Must Be Refused Before A Wallet Write'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_daily_bonus_eligibility
DO $probe$
BEGIN
  IF public.fn_ca_daily_bonus_eligibility(gen_random_uuid()) IS DISTINCT FROM 'no_profile'
    THEN RAISE EXCEPTION 'Expected Legacy Eligibility For An Unregistered Account'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.claim_daily_challenges
DO $probe$
DECLARE subject uuid := gen_random_uuid(); refused boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', subject::text, true);
  BEGIN
    PERFORM public.claim_daily_challenges(subject, ARRAY[gen_random_uuid()], NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'A claim request id is required' THEN RAISE; END IF;
    refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'Unregistered Claim Must Reach Its Existing Request Validation'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
