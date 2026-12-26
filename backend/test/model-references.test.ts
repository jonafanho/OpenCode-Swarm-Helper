import {describe, expect, it} from "vitest";
import {extractModelReferences} from "../src/lib/model-references.js";

describe("extractModelReferences", () => {
	it("collects every OpenCode model reference path and ignores non-OpenCode model keys", () => {
		const config = {
			agents: {
				coder: {model: "a/m1", fallback_models: ["a/m2", "a/m3", 7, null]},
				"odd name": {model: "a/m4"},
				empty: {},
			},
			swarms: {
				feature: {
					agents: {
						planner: {model: "b/m5", fallback_models: ["b/m6"]},
					},
				},
				broken: null,
			},
			skill_improver: {model: "c/m7", fallback_models: ["c/m8"]},
			spec_writer: {model: "c/m9"},
			council: {
				general: {
					members: [{model: "d/m10"}, {model: 3}, "nope"],
					presets: {
						fast: [{model: "d/m11"}],
						"deep-dive": [{model: 1}, {model: "d/m12"}, {model: "d/m13"}],
					},
					moderatorModel: "d/m14",
				},
			},
			full_auto: {critic_model: "e/m15"},
			auto_review: {
				validation_model: "e/m16",
				final_review: {model: "e/m17"},
			},
			architectural_supervision: {
				summary_model: "e/m18",
			},
			memory: {
				embeddings: {model: "ignored/embed"},
				retrieval: {rerank: {model: "ignored/rerank"}},
			},
			context_budget: {model_limits: {"ignored/ctx": 1000}},
			pricing: {models: {"ignored/price": {input: 1}}},
			agents_extra: {model: "ignored/extra"},
		};

		expect(extractModelReferences(config)).toEqual([
			{path: "agents.coder.model", value: "a/m1"},
			{path: "agents.coder.fallback_models[0]", value: "a/m2"},
			{path: "agents.coder.fallback_models[1]", value: "a/m3"},
			{path: "agents[\"odd name\"].model", value: "a/m4"},
			{path: "skill_improver.model", value: "c/m7"},
			{path: "skill_improver.fallback_models[0]", value: "c/m8"},
			{path: "spec_writer.model", value: "c/m9"},
			{path: "swarms.feature.agents.planner.model", value: "b/m5"},
			{path: "swarms.feature.agents.planner.fallback_models[0]", value: "b/m6"},
			{path: "council.general.members[0].model", value: "d/m10"},
			{path: "council.general.presets[\"fast\"][0].model", value: "d/m11"},
			{path: "council.general.presets[\"deep-dive\"][1].model", value: "d/m12"},
			{path: "council.general.presets[\"deep-dive\"][2].model", value: "d/m13"},
			{path: "council.general.moderatorModel", value: "d/m14"},
			{path: "full_auto.critic_model", value: "e/m15"},
			{path: "auto_review.validation_model", value: "e/m16"},
			{path: "auto_review.final_review.model", value: "e/m17"},
			{path: "architectural_supervision.summary_model", value: "e/m18"},
		]);
	});

	it("tolerates non-object documents and missing sections", () => {
		expect(extractModelReferences(null)).toEqual([]);
		expect(extractModelReferences([])).toEqual([]);
		expect(extractModelReferences({})).toEqual([]);
		expect(extractModelReferences({council: {general: {members: "nope", presets: []}}})).toEqual([]);
	});
});
