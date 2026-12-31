import { BaseError, UserRejectedRequestError } from "viem";

/** Whether an error means that the person said no in their wallet. */
export const isDeclined = (error: Error) =>
  error instanceof BaseError &&
  !!error.walk((cause) => cause instanceof UserRejectedRequestError);
