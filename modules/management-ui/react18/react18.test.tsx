import { Button } from '@base-ui/react/button';
import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it } from 'vitest';

describe('React 18 runtime', () => {
	it('runs the React 18 line', () => {
		expect(React.version.startsWith('18.')).toBe(true);
	});

	it('finds a Base UI button by role', () => {
		render(<Button>Save</Button>);

		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
	});
});
