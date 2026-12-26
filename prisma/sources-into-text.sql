-- For the version of the app from before runs, which finds the pages an answer used at the end of its text: puts the
-- lists that scripts/move-old-messages.ts moved into "sources" back there. It leaves the answers of runs as they are,
-- can be run again, and the script can move the lists again later. See okf/operations/go-live.md.
-- One transaction for each chat, which locks the chat first, as everything else does.

DO $$
DECLARE
  chat int;
BEGIN
  FOR chat IN SELECT DISTINCT "chatId" FROM "Message" WHERE sources IS NOT NULL AND "runId" IS NULL ORDER BY 1 LOOP
    PERFORM 1 FROM "Chat" WHERE id = chat FOR UPDATE;
    UPDATE "Message" SET sources = NULL, content = content || E'\n\n---\n**Sources**\n' || (
      SELECT string_agg('- [' || (s.item->>'title') || '](' || (s.item->>'url') || ')', E'\n' ORDER BY s.position)
      FROM jsonb_array_elements(sources) WITH ORDINALITY AS s(item, position)
    ) WHERE "chatId" = chat AND sources IS NOT NULL AND "runId" IS NULL;
    COMMIT;
  END LOOP;
END
$$;
