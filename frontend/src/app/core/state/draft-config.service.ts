import {Injectable, signal} from "@angular/core";

@Injectable({providedIn: "root"})
export class DraftConfigService {
	readonly content = signal<string | null>(null);

	set(content: string): void {
		this.content.set(content);
	}

	consume(): string | null {
		const value = this.content();
		this.content.set(null);
		return value;
	}
}
