import { signIn } from '~/auth';

export default function Home() {
	return (
		<main className="notice">
			<h1>teleward</h1>
			<p>Sign in to continue.</p>
			<button type="button" className="btn btn-primary" onClick={() => void signIn()}>
				Sign in
			</button>
		</main>
	);
}
