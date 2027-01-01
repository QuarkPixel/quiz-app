import IconNotes from "@tabler/icons-svelte/icons/notes";
import type { QuestionTypeDef } from "../types";
import { subjectiveLogic } from "./logic";
import Input from "./Input.svelte";
import Review from "./Review.svelte";

export const subjectiveType: QuestionTypeDef = {
  ...subjectiveLogic,
  icon: IconNotes,
  Input,
  Review,
};
