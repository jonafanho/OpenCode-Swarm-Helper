import {HttpErrorResponse} from "@angular/common/http";
import type {ApiErrorBody} from "@opencode-swarm-helper/shared";

export interface AppApiError {
	code: string;
	message: string;
	details?: unknown;
	status: number;
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
	if (typeof value !== "object" || value === null || !("error" in value)) {
		return false;
	}
	const error = (value as { error: unknown }).error;
	return (
		typeof error === "object" &&
		error !== null &&
		typeof (error as { code?: unknown }).code === "string" &&
		typeof (error as { message?: unknown }).message === "string"
	);
}

export function toAppApiError(error: unknown): AppApiError {
	if (error instanceof HttpErrorResponse) {
		if (isApiErrorBody(error.error)) {
			return {
				code: error.error.error.code,
				message: error.error.error.message,
				details: error.error.error.details,
				status: error.status,
			};
		}
		if (error.status === 0) {
			return {
				code: "NETWORK",
				message: "Network error",
				status: 0,
			};
		}
		return {
			code: "UNKNOWN",
			message: typeof error.message === "string" && error.message.length > 0 ? error.message : "Request failed",
			status: error.status,
		};
	}

	if (error instanceof Error) {
		return {code: "UNKNOWN", message: error.message, status: 0};
	}

	return {code: "UNKNOWN", message: "Request failed", status: 0};
}

export function errorCodeTranslationKey(code: string): string {
	return `errorCodes.${code}`;
}
