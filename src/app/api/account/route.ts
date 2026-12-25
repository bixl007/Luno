import { clerkClient, getAuth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { deleteUserData } from '@/lib/db/deleteUser';
import { errorSummary } from '@/lib/errorSummary';
import { route } from '@/lib/http/route';

export const DELETE = route(async (req) => {
  const { userId } = getAuth(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    await deleteUserData(userId);
  } catch (error) {
    console.error('Deleting account data failed:', errorSummary(error));
    return NextResponse.json({ error: "Your account couldn't be deleted and nothing was removed. Please try again." }, { status: 500 });
  }

  // The account goes last, so that a failure above leaves the person signed in and able to try again.
  try {
    await (await clerkClient()).users.deleteUser(userId);
  } catch (error: any) {
    if (error?.status !== 404) {
      console.error('Deleting the Clerk account failed:', errorSummary(error));
      return NextResponse.json({ error: "Your chats and settings were deleted, but your account wasn't. Please try again." }, { status: 502 });
    }
  }

  // A request that was already under way can have made the row again. Clerk's `user.deleted` event also ends here, so a
  // failure is not the person's to repeat: they can no longer sign in.
  await deleteUserData(userId).catch((error) => console.error('Deleting leftover account data failed:', errorSummary(error)));
  return NextResponse.json({ success: true });
});
