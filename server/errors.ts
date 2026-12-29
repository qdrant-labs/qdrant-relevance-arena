/*
 * SPDX-License-Identifier: Apache-2.0
 */

/** An error whose message is safe and useful to show to the user. */
export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
