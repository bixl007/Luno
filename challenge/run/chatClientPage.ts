import type { OpenPage } from "./systems";

const open: OpenPage = async ({ baseUrl, onChange, source }) => {
  const { ChatClient } = await import(source);
  return new ChatClient({ baseUrl, onChange });
};
export default open;
