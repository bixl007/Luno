// Takes the place of "@clerk/nextjs/server" in the throwaway copy: the person is whoever the door says.
export const getAuth = (req: Request) => ({ userId: req.headers.get("x-person") });
export const clerkClient = async () => ({ users: { getUser: async (id: string) => ({ id }) } });
