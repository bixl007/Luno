-- Two servers may start at the same time.
SELECT pg_advisory_xact_lock(hashtext('chatbot schema'));

CREATE TABLE IF NOT EXISTS chats (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id serial PRIMARY KEY,
  chat_id integer NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_chat_id ON messages (chat_id, id);

-- One row for each question: the reply once it is finished, and until then who writes it and how far that is. The server
-- that writes it keeps `alive_at` recent; when it stops doing so, another attempt may take over by raising `attempts`.
-- The row of a failed reply is deleted.
CREATE TABLE IF NOT EXISTS replies (
  question_id integer PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
  reply_id integer REFERENCES messages (id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0
);

-- What came later. Asked first, because ALTER TABLE would lock the table for the servers that are running.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'messages' AND column_name = 'key') THEN
    -- Chosen by the sender of a question, so that sending it again does not ask it twice.
    ALTER TABLE messages ADD COLUMN key text;
    CREATE UNIQUE INDEX messages_key ON messages (chat_id, key);
  END IF;
  IF NOT EXISTS (SELECT FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'replies' AND column_name = 'alive_at') THEN
    ALTER TABLE replies ADD COLUMN alive_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN text text NOT NULL DEFAULT '';
  END IF;
  IF to_regclass('replies_reply_id') IS NULL THEN
    CREATE INDEX replies_reply_id ON replies (reply_id);
  END IF;
END $$;
