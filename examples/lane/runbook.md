# How to do the work

This lane improves one error message in a small project. Its kind is `fix`: the result is a code change with a diff.

1. Run the project's own test (`node --test project/`) and read the message it checks.
2. Rewrite the message to follow the taste file. Change the test that pins the old words in the same change.
3. Run the test again. Record the before and after message as text, since this lane has no pictures.
4. Tier 1 when the message is wrong or empty, tier 2 when it is only unclear.
