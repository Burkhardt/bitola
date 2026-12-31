import { inspect, type Rule } from "./index.js";
type Context = {
	filename: string;
	sourceCode: { getText(): string };
	report(d: { range: [number, number]; message: string; hint: string }): void;
};
function rule(id: Rule) {
	return {
		create(ctx: Context) {
			return {
				Program() {
					for (const { start, end, diagnostic: d } of inspect(ctx.filename, ctx.sourceCode.getText())) {
						if (d.ruleId === id) {
							ctx.report({ range: [start, end], message: d.message, hint: d.suggestion });
						}
					}
				},
			};
		},
	};
}
export default {
	name: "bitola",
	rules: { rai049: rule("RAI049"), rai024: rule("RAI024"), rai025: rule("RAI025"), rai026: rule("RAI026") },
};
