import {HttpClient, HttpParams} from "@angular/common/http";
import {inject, Injectable} from "@angular/core";
import type {ConfigContentResponse, ConfigResetResponse, ConfigSaveResponse, ConfigValidationResult, GenerateConfigRequest, GenerateConfigResponse, HealthResponse, ModelCatalogResponse, SnapshotDetail, UpdateApplyResponse, UpdateCheckResult, UpdateStatusResponse} from "@opencode-swarm-helper/shared";
import {Observable} from "rxjs";

@Injectable({providedIn: "root"})
export class ApiService {
	private readonly http = inject(HttpClient);

	getHealth(): Observable<HealthResponse> {
		return this.http.get<HealthResponse>("/api/health");
	}

	getConfig(): Observable<ConfigContentResponse> {
		return this.http.get<ConfigContentResponse>("/api/config");
	}

	validateConfig(content: string): Observable<ConfigValidationResult> {
		return this.http.post<ConfigValidationResult>("/api/config/validate", {content});
	}

	saveConfig(content: string): Observable<ConfigSaveResponse> {
		return this.http.put<ConfigSaveResponse>("/api/config", {content});
	}

	resetConfig(): Observable<ConfigResetResponse> {
		return this.http.post<ConfigResetResponse>("/api/config/reset", {});
	}

	getSnapshot(name: string): Observable<SnapshotDetail> {
		return this.http.get<SnapshotDetail>(`/api/config/snapshots/${encodeURIComponent(name)}`);
	}

	getModels(refresh = false): Observable<ModelCatalogResponse> {
		let params = new HttpParams();
		if (refresh) {
			params = params.set("refresh", "true");
		}
		return this.http.get<ModelCatalogResponse>("/api/models", {params});
	}

	generateConfig(request: GenerateConfigRequest): Observable<GenerateConfigResponse> {
		return this.http.post<GenerateConfigResponse>("/api/generate", request);
	}

	getUpdateStatus(): Observable<UpdateStatusResponse> {
		return this.http.get<UpdateStatusResponse>("/api/update");
	}

	checkForUpdates(): Observable<UpdateCheckResult> {
		return this.http.post<UpdateCheckResult>("/api/update/check", {});
	}

	applyUpdates(): Observable<UpdateApplyResponse> {
		return this.http.post<UpdateApplyResponse>("/api/update/apply", {});
	}
}
