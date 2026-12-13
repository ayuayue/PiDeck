import { runUserDataNameMigration, type UserDataNameMigration, type UserDataNameMigrationInput } from "./userDataNameMigration";

export function migratePackagedUserData(input: UserDataNameMigrationInput & { isPackaged: boolean; explicitDir?: string }): UserDataNameMigration | null {
	if (!input.isPackaged || input.explicitDir || input.portableOrExplicit) return null;
	return runUserDataNameMigration(input);
}
