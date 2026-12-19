-- No arbitrator: the admin account is named Admin again. Its earlier actions keep the name they were made under.
UPDATE acct.accounts SET name = 'Admin' WHERE admin AND username = 'admin';
