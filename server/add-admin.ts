import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { User } from '../shared/User.js';
import { dataFile, ensureDefaultRoom, hashPassword, loadData, saveData } from './store.js';

function parseArgs(argv: string[]): { username?: string; password?: string } {
    const args = argv.filter(arg => arg !== '--');
    let username: string | undefined;
    let password: string | undefined;
    const positional: string[] = [];

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if ((arg === '--username' || arg === '-u') && i + 1 < args.length) {
            username = args[++i];
        } else if ((arg === '--password' || arg === '-p') && i + 1 < args.length) {
            password = args[++i];
        } else {
            positional.push(arg);
        }
    }

    return {
        username: username ?? positional[0],
        password: password ?? positional[1],
    };
}

async function promptText(question: string, silent = false): Promise<string> {
    let muted = false;
    const output = new Writable({
        write(chunk, encoding, callback) {
            if (!muted) stdout.write(chunk, encoding);
            callback();
        },
    });
    const rl = createInterface({ input: stdin, output, terminal: Boolean(stdin.isTTY) });
    try {
        stdout.write(question);
        muted = silent;
        const answer = await rl.question('');
        if (silent) stdout.write('\n');
        return answer;
    } finally {
        rl.close();
    }
}

async function main(): Promise<void> {
    const parsed = parseArgs(process.argv.slice(2));
    let username = parsed.username?.trim();
    if (!username && stdin.isTTY) {
        username = (await promptText('Admin username: ')).trim();
    }
    if (!username) {
        console.error('Usage: pnpm run add-admin -- <username> [password]');
        process.exit(1);
    }

    let password = parsed.password;
    if (password === undefined) {
        if (!stdin.isTTY) {
            console.error('Password is required in non-interactive mode: add-admin <username> <password>');
            process.exit(1);
        }
        password = await promptText(`Admin password for "${username}": `, true);
        const confirm = await promptText('Confirm password: ', true);
        if (password !== confirm) {
            console.error('Passwords do not match.');
            process.exit(1);
        }
    }

    if (!password || password.trim().length === 0) {
        console.error('Password must not be empty.');
        process.exit(1);
    }

    const data = loadData();
    const { room: defaultRoom } = ensureDefaultRoom(data);
    const existing = data.users.find(user => user.username.toLowerCase() === username.toLowerCase());
    const passwordHash = hashPassword(password);

    if (existing) {
        existing.role = 'admin';
        existing.passwordHash = passwordHash;
        saveData(data);
        console.log(`Updated admin "${existing.username}" in ${dataFile}`);
    } else {
        const admin = new User(randomUUID(), username, 'default', false, 'admin', passwordHash);
        data.users.push(admin);
        if (!data.bans.some(ban => ban.isBanned(admin.username, defaultRoom.id))) {
            defaultRoom.addParticipant(admin.id);
        }
        saveData(data);
        console.log(`Added admin "${admin.username}" in ${dataFile}`);
    }
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
