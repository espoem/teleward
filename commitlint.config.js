// Commit bodies are unwrapped paragraphs (house style), so only the header length is enforced. A subject may start with
// an acronym ("AWS deploy …"), so sentence case is allowed; the other config-conventional cases stay forbidden.
export default {
	extends: ['@commitlint/config-conventional'],
	rules: {
		'body-max-line-length': [0],
		'footer-max-line-length': [0],
		'subject-case': [2, 'never', ['start-case', 'pascal-case', 'upper-case']],
	},
};
