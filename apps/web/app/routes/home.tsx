import { signIn } from '~/auth';

export default function Home() {
	return (
		<main>
			<h1>teleward</h1>
			<p>Sign in to continue.</p>
			<button type="button" onClick={() => void signIn()}>
				Sign in
			</button>
		</main>
	);
}
